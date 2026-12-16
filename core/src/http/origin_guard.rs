//! Proteção do daemon no modo desktop contra páginas da web.
//!
//! No modo desktop o daemon não exige segredo nas rotas HTTP (a extensão e o
//! custom app do Spicetify chamam direto). Sem esta camada, qualquer site
//! aberto no navegador conseguiria disparar `POST /chat`, `/storage/erase` ou
//! abrir o `/ws` e ler o `/config` (que entrega o segredo do bridge).
//!
//! Regras (só no modo desktop):
//! - Se a requisição traz `Origin`, ela precisa estar na lista permitida;
//!   do contrário responde 403 `origin_not_allowed`. Clientes MCP, o proxy
//!   stdio e scripts locais não mandam `Origin` e continuam funcionando.
//! - Se o daemon escuta em loopback, o `Host` também precisa ser loopback
//!   (proteção contra DNS rebinding); do contrário responde 403
//!   `host_not_allowed`.
//!
//! Origens permitidas: o renderer do Spotify desktop
//! (`https://xpui.app.spotify.com`), os
//! esquemas internos `sp:` / `spotify:`, páginas servidas em loopback e as
//! origens extras da variável `EUTERPE_ALLOWED_ORIGINS` (separadas por
//! vírgula; `*` desliga a checagem de origem).

use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

use crate::AppState;

/// Variável de ambiente com origens extras permitidas.
pub const EXTRA_ORIGINS_ENV: &str = "EUTERPE_ALLOWED_ORIGINS";

/// Host do renderer do Spotify desktop, onde rodam a extensão e o custom app.
pub const SPOTIFY_RENDERER_HOST: &str = "xpui.app.spotify.com";

fn extra_origins() -> Vec<String> {
    std::env::var(EXTRA_ORIGINS_ENV)
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().trim_end_matches('/').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

/// Separa `scheme://host[:port]` em (scheme, host sem porta).
fn split_origin(origin: &str) -> Option<(String, String)> {
    let (scheme, rest) = origin.split_once("://")?;
    let authority = rest.split('/').next().unwrap_or("");
    Some((scheme.to_ascii_lowercase(), host_without_port(authority)))
}

/// Remove a porta de um `host[:port]`, preservando IPv6 entre colchetes.
fn host_without_port(authority: &str) -> String {
    let authority = authority.trim().to_ascii_lowercase();
    if let Some(end) = authority.strip_prefix('[').and_then(|r| r.find(']')) {
        return authority[..end + 2].to_string();
    }
    match authority.rsplit_once(':') {
        Some((host, port)) if port.chars().all(|c| c.is_ascii_digit()) => host.to_string(),
        _ => authority,
    }
}

/// `true` para nomes que sempre resolvem para a própria máquina.
pub fn is_loopback_host(host: &str) -> bool {
    let host = host.trim_end_matches('.');
    matches!(host, "localhost" | "[::1]" | "::1")
        || host.ends_with(".localhost")
        || host
            .parse::<std::net::Ipv4Addr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false)
}

/// Decide se uma origem de navegador pode falar com o daemon.
pub fn origin_allowed(origin: &str) -> bool {
    let normalized = origin.trim().trim_end_matches('/').to_ascii_lowercase();
    let extras = extra_origins();
    if extras.iter().any(|o| o == "*" || *o == normalized) {
        return true;
    }
    // Esquemas internos do cliente Spotify.
    if normalized.starts_with("sp:") || normalized.starts_with("spotify:") {
        return true;
    }
    let Some((scheme, host)) = split_origin(&normalized) else {
        return false;
    };
    match scheme.as_str() {
        "https" => {
            // Só o renderer do cliente desktop. Outros subdomínios da Spotify
            // (fórum, web player) não precisam falar com o daemon.
            host == SPOTIFY_RENDERER_HOST || is_loopback_host(&host)
        }
        "http" => is_loopback_host(&host),
        _ => false,
    }
}

fn reject(code: &str) -> Response {
    (StatusCode::FORBIDDEN, Json(json!({ "error": code }))).into_response()
}

fn listens_on_loopback(state: &AppState) -> bool {
    let host = state.cfg.host.trim();
    is_loopback_host(&host.to_ascii_lowercase())
}

/// Checagem pura, separada do middleware para os testes de unidade.
pub fn check(headers: &HeaderMap, loopback_only: bool) -> Result<(), &'static str> {
    if let Some(origin) = headers.get(header::ORIGIN) {
        let origin = origin.to_str().unwrap_or("");
        if !origin_allowed(origin) {
            return Err("origin_not_allowed");
        }
    }
    if loopback_only {
        if let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) {
            if !is_loopback_host(&host_without_port(host)) {
                return Err("host_not_allowed");
            }
        }
    }
    Ok(())
}

/// Middleware: só atua no modo desktop. O modo headless já exige o segredo.
pub async fn origin_guard(State(state): State<AppState>, request: Request, next: Next) -> Response {
    if !state.bridge.is_headless() {
        if let Err(code) = check(request.headers(), listens_on_loopback(&state)) {
            tracing::warn!(
                origin = ?request.headers().get(header::ORIGIN),
                host = ?request.headers().get(header::HOST),
                path = %request.uri().path(),
                "requisição recusada ({code}); se for um cliente legítimo, inclua a origem em {EXTRA_ORIGINS_ENV}"
            );
            return reject(code);
        }
    }
    next.run(request).await
}

/// Predicado usado pelo CORS para refletir só origens permitidas.
pub fn cors_predicate(origin: &HeaderValue) -> bool {
    origin.to_str().map(origin_allowed).unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(origin: Option<&str>, host: Option<&str>) -> HeaderMap {
        let mut h = HeaderMap::new();
        if let Some(o) = origin {
            h.insert(header::ORIGIN, HeaderValue::from_str(o).unwrap());
        }
        if let Some(v) = host {
            h.insert(header::HOST, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    #[test]
    fn spotify_and_loopback_origins_are_allowed() {
        for o in [
            "https://xpui.app.spotify.com",
            "https://xpui.app.spotify.com/",
            "sp://xpui",
            "spotify:app:euterpe",
            "http://127.0.0.1:5173",
            "http://localhost:8337",
            "http://[::1]:3000",
        ] {
            assert!(origin_allowed(o), "{o} deveria passar");
        }
    }

    #[test]
    fn random_websites_are_rejected() {
        for o in [
            "https://evil.example",
            "https://spotify.com.evil.example",
            "https://evilspotify.com",
            "https://community.spotify.com",
            "https://open.spotify.com",
            "http://xpui.app.spotify.com",
            "http://192.168.0.10",
            "null",
            "",
        ] {
            assert!(!origin_allowed(o), "{o} deveria ser recusada");
        }
    }

    #[test]
    fn requests_without_origin_still_work() {
        assert_eq!(check(&headers(None, Some("127.0.0.1:8337")), true), Ok(()));
        assert_eq!(check(&headers(None, None), true), Ok(()));
    }

    #[test]
    fn dns_rebinding_host_is_rejected_on_loopback() {
        assert_eq!(
            check(&headers(None, Some("attacker.example:8337")), true),
            Err("host_not_allowed")
        );
        assert_eq!(check(&headers(None, Some("localhost:8337")), true), Ok(()));
        assert_eq!(check(&headers(None, Some("[::1]:8337")), true), Ok(()));
        // Escutando fora do loopback (ex.: 0.0.0.0) o Host é livre.
        assert_eq!(
            check(&headers(None, Some("meu-pc.lan:8337")), false),
            Ok(())
        );
    }

    #[test]
    fn foreign_origin_is_rejected_even_with_loopback_host() {
        assert_eq!(
            check(
                &headers(Some("https://evil.example"), Some("127.0.0.1:8337")),
                true
            ),
            Err("origin_not_allowed")
        );
    }
}
