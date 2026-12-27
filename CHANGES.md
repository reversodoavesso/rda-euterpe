# Euterpe — Changes

# Quem adicionou cada faixa

`get_playlist_tracks` devolve `added_by` (usuário do Spotify) e `added_at` em cada faixa. O Spotify já mandava os dois, mas o sidecar e a extensão os descartavam, então não dava para saber o que cada pessoa adicionou numa playlist colaborativa. Faixas repetidas mantêm autor e data próprios; sem a informação, os campos vêm `null`.

# Edição de playlist só com as diferenças

`replace_playlist_tracks` (também usada pelo desfazer, pelo editor web e pelo workbench) não apaga mais a playlist para adicionar tudo de novo. Compara a playlist atual com a lista pedida e só remove o que sobra, move o que está fora do lugar e adiciona o que falta, já na posição certa. Lista igual não gera escrita, e as faixas mantidas preservam a data de inclusão.

- **Sidecar** (`headless-lab/sidecar/playlist_diff.go`): tudo vai em uma única alteração atômica com `REM`, `MOV` e `ADD`.
- **Extensão** (`planPlaylistDiff` em `euterpe.js`): `PlaylistAPI.remove/move/add` por `uid`; sem ela, a Web API reordena com `range_start`/`insert_before`. Na Web API, uma faixa repetida que perde cópias sai inteira e volta, porque a remoção é por URI.
- **Repetidas** são mantidas também na extensão; antes o desfazer as perdia.
- **Interrupção** (erro, 429 ou 24 s): devolve `partial_replace` com o que já foi feito; repetir a chamada aplica só o que falta.
- **Leitura inesperada** da playlist cancela a escrita em vez de contar como playlist vazia.

A testar no Spotify de verdade: `MOV` no sidecar e `PlaylistAPI.move` na extensão, inclusive numa reordenação grande.

# Correções de segurança e bugs (auditoria de 2026-12-16)

**Status:** 308 testes Rust, 59 testes Python e 26 testes do front web passando. `cargo clippy --all-targets -D warnings` limpo. `cargo fmt --check` já falhava antes desta mudança em vários arquivos; só o arquivo novo foi formatado.

## Segurança

1. **Daemon no modo desktop fechado para sites externos** (`core/src/http/origin_guard.rs`): requisições com `Origin` fora da lista (renderer do Spotify `https://xpui.app.spotify.com`, `sp:`/`spotify:`, páginas em loopback e `EUTERPE_ALLOWED_ORIGINS`) recebem 403 `origin_not_allowed`. Com o daemon em loopback, `Host` não loopback recebe 403 `host_not_allowed` (DNS rebinding). O CORS deixou de ser `*`. Clientes sem `Origin` (MCP, proxy stdio, scripts) não mudam.
2. **A chave salva do provedor não vai mais para outro endereço**: em `POST /providers/test` e `GET /models`, com `baseUrl` diferente do configurado, só vale a chave enviada na própria requisição. Trocar o endereço de um provedor em `POST /providers` sem mandar chave apaga a chave salva.
3. **Sem segredos padrão no cliente RDA AI** (`web/rda_ai_client.py`): sem `RDA_AI_M2M_SECRET` / `RDA_AI_DELEGATION_SECRET` a assinatura falha com `MissingSecretError` em vez de usar um valor fixo do código.

## Bugs

1. **Undo restaurava a playlist já modificada**: o observador de mudanças gravava o estado novo como snapshot de undo. Agora grava em `playlist_observed`, e o undo só usa snapshots feitos antes de uma escrita do Euterpe.
2. **Snapshot vazio ou cortado em 300 faixas**: o snapshot antes de escrever pede `complete: true`; a extensão lê até 10.000 faixas e falha (`snapshot_unavailable` / `snapshot_incomplete`) em vez de devolver lista vazia ou cortada. No desktop, sem snapshot as escritas de faixas (`add_tracks`, `remove_tracks`, `replace_playlist_tracks`) são canceladas; renomear, trocar capa e apagar seguem como antes.
3. **429 perdia o tempo de espera**: o `data` (com `retry_after_seconds`) do erro da extensão agora chega ao loop e ao MCP.
4. **"Aprovar e Publicar" não publicava**: a aprovação pendente fica em `curation_runs`; o botão confere o hash, recusa se a curadoria mudou, cria a playlist com as faixas aprovadas (uma única vez) e marca a curadoria como concluída quando o Spotify confirma. Etapas de pesquisa só aceitam ferramentas de leitura; `status` e `dramaturgia` passam a ser validados. A UI ainda não tem como escolher `selected_tracks`; sem faixas, o banner avisa e não mostra o botão.
5. **Substituir faixas acima de 100 pela Web API falhava**: o caminho Web faz `PUT` com as primeiras 100 e acrescenta o resto em blocos de 100; se um bloco falhar, devolve `partial_replace` com quantas faixas entraram. O caminho interno lê a playlist inteira antes de substituir, e um formato inesperado do `getContents` cai para a Web API em vez de virar playlist vazia.
6. **`restore_library`**: `backup_id` só aceita nome simples (sem pastas ou `..`), e a tool respeita o `deny` e a lista de permitidas do gate como as outras escritas.

## A testar no Spotify de verdade

- A origem do renderer usada pela extensão e pelo custom app. Se algum cliente for recusado, o log do daemon mostra a origem e ela pode ir em `EUTERPE_ALLOWED_ORIGINS`.
- Substituição de playlist com mais de 100 faixas pela Web API.

# v2.4 — Multiplataforma, Autostart Nativo e Gestão de Playlists (45 Tools)

**Data:** 2026-10-20 · **Status:** 140 testes unitários + 12 suites de integração em `core/` passando; testes de plataforma em `app/tests/` passando; smoke tests de ciclo de vida e daemon passando (100% verde).

## Resumo das entregas

1. **Multiplataforma e Autostart Nativo por Usuário:**
   - Suporte a Windows (atalho oculto), Linux (systemd user unit com fallback XDG Autostart) e macOS (LaunchAgent).
   - Build Rust usando o host nativo por padrão; seleção de binário por plataforma/arquitetura (x64 e ARM64).
   - Manipulação de SIGTERM no Unix para encerramento gracioso; `/health` expõe `pid` e `executable`.
   - Gerenciamento e migração de dados respeitando caminhos canônicos (`XDG_DATA_HOME` / `Library/Application Support`).
   - Guia de operação e compatibilidade em `docs/platforms.md` e pipeline de CI multiplataforma (`.github/workflows/platforms.yml`).

2. **Nova Tool MCP e Client: `delete_playlist` (Catálogo expandido para 45 tools):**
   - Tool mutante com confirmação do usuário para deleção ou desinscrição de playlists por ID ou em lote (`playlist_ids`).
   - Resolução em cascata via Tier 1 (`RootlistAPI` -> `LibraryAPI` -> CosmosAsync -> Web API).
   - Catálogo total expandido para 29 client tools + 16 server tools = 45 tools.

3. **Resiliência e Inicialização da Extensão:**
   - Consulta segura a `window.Spicetify` protegendo contra `ReferenceError` em carregamentos assíncronos antecipados.
   - Suporte a paginação e `offset` configurável em `get_saved_tracks` (`MAX_SAVED_TRACKS` / `max_saved_tracks`).
   - Snippets MCP dinâmicos no painel de UI baseados no caminho real do binário e plataforma (`mcp-config.js`).

4. **Testes e Validação:**
   - Suíte de ciclo de vida isolado (`tools/smoke-lifecycle.py`) e smoke test E2E (`tools/smoke-daemon.ps1`) cobrindo 45 tools.
   - Testes unitários de geração e parsing multiplataforma em `app/tests/install-platform.test.mjs`.

Registro das mudanças, do que foi provado por teste e das pendências com gatilho.
Histórico: v1 = auditoria i18n/prompts/clean-code (seção "v1" abaixo); v2 = refatoração
de `PLAN-REFACTOR.md` (MCP + providers + UI + daemon Rust).

---

# v2.3 — Event-Driven Playlist Diff & Versionamento Incremental

**Data:** 2026-10-14 · **Status:** Fases 5.1 a 5.4 de `PLAN-DIFF-ENGINE.md` concluídas; 136 testes em `core/` e 14 no agente Node passando (100% verde).

## Resumo das entregas

1. **Diff Engine Estruturado (`core/src/tools/server/diff.rs`):**
   - Hashing determinístico FNV-1a de 64 bits para assinaturas instantâneas de sequências de faixas.
   - Algoritmo de cálculo de delta que separa adições, remoções e movimentações de posição (`moved: [{ uri, from_index, to_index }]`).
2. **Esquema Incremental no SQLite (`core/src/store/db.rs` e `snapshots.rs`):**
   - Criação da tabela `playlist_diffs` com ponteiro para o delta pai (`parent_diff_id`), contadores (`added_count`, `removed_count`, `reordered`), hash e payload JSON do delta.
   - Funções `record_diff()`, `get_latest_hash()` e `get_diff_history()`.
3. **Observador Reativo em Tempo Real (`app/euterpe-extension/euterpe.js`):**
   - Integração com o barramento de eventos interno `Platform.PlaylistAPI.getEvents().addListener("operation")`.
   - Debounce de 1500ms e cálculo do hash FNV-1a no client: descarta silenciosamente se o hash for idêntico ao estado prévio (**Zero Polling, Zero I/O desnecessário**).
   - Extração do array pós-evento via Tier 1 em memória (**Zero consumo de chamadas HTTP da Web API**).
4. **Protocolo WebSocket & Despacho (`core/src/protocol/mod.rs` e `core/src/ws/mod.rs`):**
   - Nova mensagem `event.playlist_modified` com `playlist_id`, `hash` e `uris`.
   - Daemon compara o hash contra o último do banco: se idêntico, encerra imediatamente sem I/O; se diferente, calcula o diff e grava o novo snapshot e delta.
5. **Tool MCP `spotify_get_playlist_history`:**
   - Permite aos agentes inspecionarem a linha do tempo e o changelog de versões de qualquer playlist.
   - Catálogo canônico expandido para **27 client tools + 16 server tools = 43 tools**.

---

# v2.2 — Resiliência de Rate Limiting, Tier 1, Operações em Lote e Governança

**Data:** 2026-10-14 · **Status:** Fases 1 a 4 de `PLAN-IMPROVEMENTS.md` concluídas; 135 testes em `core/` e 14 no agente Node passando (100% verde).

## Resumo das entregas

1. **Fase 1 — Resiliência & Tier 1 Spicetify:**
   - **429 Cooldown Informativo:** Captura do header `Retry-After` propagando `{ ok: false, code: "rate_limited", retry_after_seconds, hint }` para o bridge e empacotamento no protocolo MCP com `isError: true`.
   - **Blindagem do Tier 1 na Criação de Playlists:** Cascata de criação em `Access.platform.createPlaylist` (`RootlistAPI({after:"end"})` → `RootlistAPI({})` → `RootlistAPI(name)` → `CosmosAsync.post("sp://core-playlist/v1/rootlist")`).

2. **Fase 2 — Capas Locais & Dump da Biblioteca:**
   - **Capas Polimórficas em `prepare_cover`:** Suporte automático a `file_path` local (`tokio::fs::read`), `data:image/...;base64` inline e URLs remotas HTTP/HTTPS com compressão progressiva JPEG $\le 256$ KB e max 600x600.
   - **Extração Instantânea (`dump_library`):** Extrai a biblioteca completa em <2s via `Platform.LibraryAPI` e `PlaylistAPI` sem gastar requisições da Web API.

3. **Fase 3 — Operações em Lote & Auto-Chunking:**
   - **Auto-Chunking:** Fatiamento transparente em lotes de 100 músicas tanto no Tier 1 quanto no fallback Web API para arrays de qualquer tamanho.
   - **Nova Tool de Cliente `batch_create_playlists`:** Criação em lote de múltiplas playlists com controle de `delay_between_ms` e confirmação de mutação.

4. **Fase 4 — Governança, Analytics & Backups:**
   - **Auditoria de Órfãos (`find_orphans`):** Identifica músicas originais esquecidas durante reorganização ou curadoria.
   - **Matriz de Sobreposição (`analyze_overlap`):** Calcula coeficiente de similaridade Jaccard e faixas compartilhadas entre playlists.
   - **Backups da Biblioteca (`backup_library` e `restore_library`):** Snapshots completos gravados em disco (`data/backups/`) com data/hora e capacidade de restauração automática.
   - **Catálogo Sincronizado:** Catálogo expandido para **27 client tools + 15 server tools = 42 tools**, mantendo paridade estrita nos fixtures determinísticos.

---

# v2.1 — Auditoria de Código, Correção de Bugs nos Adapters, Design System e Hardening

**Data:** 2026-10-14 · **Status:** Auditoria completa e correções aplicadas; todos os testes verdes.

## Resumo das correções e melhorias

1. **Gemini Adapter (`core/src/llm/adapters/gemini.rs`):**
   - **Correção de chamada consecutiva de tools:** No Gemini, múltiplos turnos de `"user"` consecutivos disparam erro HTTP 400 (`functionResponse must follow functionCall`). A conversão canônica agora agrupa/mescla blocos contínuos de `functionResponse` dentro de um único turno `"user"` contendo múltiplos `parts`.
   - Adicionado teste unitário `consecutive_tool_results_are_merged_into_a_single_turn()`.
   - Removida variável redundante/inutilizada `seen_calls`.
2. **Ollama Adapter (`core/src/llm/adapters/ollama.rs`):**
   - **Mapeamento de `max_tokens`:** O campo `req.max_tokens` era ignorado na montagem do payload Ollama. Agora é repassado como `num_predict` no objeto `options`.
   - Adicionado teste unitário `options_include_temperature_and_num_predict()`.
3. **Settings Controller Race Condition (`core/src/http/settings.rs`):**
   - Na rota `PUT /settings`, caso `activeProfile` viesse junto com `activeProvider` ou `activeModel`, a leitura do ID do perfil ativo resolvia o estado prévio do banco. Corrigido para priorizar `patch.active_profile`.
   - Adicionado guard `patch.profiles.is_none()` para evitar sobrescrever a lista inteira de perfis ao atualizar apenas o perfil ativo.
4. **Storage Controller (`core/src/http/storage.rs`):**
   - Limpeza de aviso do clippy em `db_stats` eliminando operador `?` redundante.
5. **SSE Cancel Token Simplification (`core/src/llm/loop.rs`):**
   - Simplificação idiomática de `.map_or(false, |t| t.is_cancelled())` para `.is_some_and(|t| t.is_cancelled())`.
6. **UI & Design System (`app/euterpe-app/`):**
   - Correção de corrupção de caracteres UTF-8 (mojibake) em `app/euterpe-app/ui/ds.js`.
   - Remoção de dead code legado em `app/euterpe-app/ui/chat.js` (resquícios das abas superiores e seletores obsoletos: `showSettings`, `providerOptions`, `mapModelIds`, estilos de tabs antigas).
   - Validação de `canFlavor` em `chat.js` para checar `TOOL_FLAVOR[raw]`.
   - Sincronização explícita de `meta` pós-patch em `app/euterpe-app/ui/settings.js`.
   - Atualização das dicas de navegação por voz em `app/euterpe-app/lib/voice.js` para referenciar a nova navegação lateral (Rail).
7. **Formulário de Provedores Customizados e Suporte a Modelos Locais (`llama-server` e Custom API):**
   - **Formulário Completo para APIs Customizadas:** Em `app/euterpe-app/ui/settings.js`, os cards de provedores customizados agora exibem campos para editar Nome de exibição, Protocolo (`openai-compat`, `ollama`, `anthropic`, `gemini`), Endpoint URL (`base_url`), digitação livre do nome do modelo (`TextInput` para evitar bloqueio por lista vazia de modelos) sincronizado com o dropdown de modelos descobertos, e campo de chave com indicação clara de que é opcional para servidores locais.
   - **Múltiplos Provedores Customizados:** Adicionado botão `+ Adicionar API customizada / modelo local` permitindo criar múltiplos endpoints locais ou remotos.
   - **Carregamento Dinâmico de Provedores em Disco:** Em `core/src/http/providers.rs` e `core/src/providers/registry.rs`, os provedores criados ou editados no `config.json` são agora carregados dinamicamente sem necessidade de reiniciar o daemon.
   - **Preset `llama-server` e Chave Opcional para Endpoints Locais:** Adicionado preset `llama-server` (`http://127.0.0.1:8080/v1`) e dispensa de verificação de chave de API obrigatória para conexões de loopback (`127.0.0.1`, `localhost`).
8. **Validação de Testes e Compilação:**
   - 135 testes unitários em `core/` passando (100%).
   - 14 testes de oráculo em `agent/` passando (100%).
   - Testes de integração `profiles_api` e `parity_http` passando (100%).
   - `cargo check --all-targets` limpo com 0 warnings e 0 erros.
   - Bundle de produção compilado via `npm run build` em `app/` (184.6 KiB).

---

# v2 — Refatoração completa (`PLAN-REFACTOR.md`, decisões D1–D6)

**Data:** 2026-10-14 · **Baseline de partida:** `12dd2ae` · **Status:** F0–F5 e F7 aplicadas;
F6 aplicada (UI modularizada + painel de setup/MCP); **todos os gates verdes**.

## Resumo executivo

O backend deixou de ser um servidor Node e virou **um único `euterpe.exe`** (Rust, sem Docker),
que assume a porta `8337`, mantém o contrato WS congelado da extensão, serve o **MCP** por
Streamable HTTP **e** por stdio, roda o **loop LLM agentic** com 4 wires de provider e executa as
tools de servidor com cadeia própria de busca na web. A extensão **não mudou uma linha de
protocolo** — a única alteração nela é o nó `runtime` do probe da Fase 0.

## Fase 0 — Preflight

| O quê | Onde |
|---|---|
| Medição de R1 (`typeof require`, `process.versions`) no nó `runtime` do probe | `app/euterpe-extension/euterpe.js` (`runProbe()`) |
| Toolchain fixado (canal 1.99.0, host `x86_64-pc-windows-gnu`) | `core/rust-toolchain.toml`, `core/.cargo/config.toml` |
| Crate mínimo validando toolchain + toda a árvore de deps | `core/Cargo.toml` |

**Decisão registrada (D2):** o autostart default é o **atalho de Startup**
(`tools/install-startup.ps1`, `euterpe install-startup`). O caminho "spawn pelo renderer" fica
disponível mas não é assumido, porque a medição de `runtime.node` só existe após rodar o mod com
o daemon de pé. Ver `PLAN.md` §1.

**R2 (toolchain) — o que foi descoberto na prática e está documentado em `core/README.md` §1:**
`LLVM-MinGW` **não** serve para linkar o std do Rust (falta `libgcc.a` → `lld: error: unable to
find library -lgcc`); foi instalado **WinLibs POSIX/UCRT** (GCC de verdade) e o host virou
`x86_64-pc-windows-gnu`. Sem MSVC (instalar Build Tools exige admin).

## Fase 1 — Goldens e corpus

| Artefato | Gerado por |
|---|---|
| `core/tests/fixtures/tools_{client,server,mutating,counts}.json` | `agent/tools/export-goldens.mjs` |
| `core/tests/fixtures/system_prompt_{en,ptbr,debug,ptbr_debug}.txt` | idem |
| `core/tests/fixtures/{suggestions,routing}_prompt_{en,ptbr}.txt` | idem |
| `core/tests/fixtures/{trim_final,parse_suggestions,normalize_locale}_cases.json` | idem |
| `core/tests/fixtures/i18n_keys.json`, `schema.sql` | idem |
| `core/src/assets/tools.json`, `core/src/assets/prompts.json` (**runtime**, D5) | idem |
| `core/tests/fixtures/sessions/*.jsonl` (**gitignored** — dado pessoal) | `agent/tools/export-replay-corpus.mjs` |

Para manter os goldens exportáveis, o agente Node ganhou exports **aditivos**
(`buildSystemPrompt`, `SUGGESTIONS_PROMPT`, `buildRoutingPrompt`, `FORCE_ANSWER_MSG`,
`MAX_FINAL_LENGTH`, `STREAM_DELAY_MS`, `SUGGESTIONS_MAX_TOKENS`, `SCHEMA_SQL`). Nenhuma mudança de
comportamento; `npx tsc --noEmit` e `npm test` seguem verdes.

**Números medidos:** catálogo congelado em **25 client + 11 server = 36**; corpus de replay com
**216 tool calls reais** em 8 sessões (o plano estimava 368 — a diferença é que o corpus só conta
`tool.call` já registrados e exclui `probe`).

## Fase 2 — `euterpe.exe` assume a 8337

**Módulos entregues** (um por responsabilidade): `main`, `cli`, `paths`, `config`, `secrets`,
`logging`, `i18n`, `protocol`, `bridge`, `ws`, `store/{db,history,snapshots,cache,settings}`,
`http/*`, `upstream`.

**Invariantes §2.3 implementadas e testadas** (`tests/bridge_concurrency.rs`):

1. registry é `HashMap<Uuid, ClientHandle>` — só o **mais recente** é ativo (sem o bug do
   `activeClient` singular);
2. `mutation_lock` ⇒ **exatamente uma** mutação em voo (o teste mede o pico de propostas
   concorrentes e exige `peak == 1`);
3. sem extensão ⇒ `{ok:false,code:"client_offline"}` **imediato** (teste mede `< 250 ms`);
4. id de chamada em voo não é reaproveitado (`duplicate_call_id`);
5. `pending` global ⇒ o MCP chama tools em paralelo, fora da fila serial do chat
   (8 chamadas concorrentes testadas).

**Espelho / flip (D6):** `CHAT_UPSTREAM=ws://127.0.0.1:8338/ws` faz o daemon abrir **uma**
conexão de saída para o agente Node, encaminhar o chat para cima e retransmitir tudo o que desce
para a extensão, sem duplicar nenhuma chamada às APIs internas do Spotify. Vazio ⇒ loop LLM
nativo. O flip é 1 variável e **não exige mudar o Node** (ele já fala o mesmo WS).

## Fase 3 — MCP

- **Um só catálogo (D5)**: `core/src/tools/catalog.rs` alimenta `tools/list` do MCP **e**
  `allToolSchemas` do loop. Nomes `spotify_<name>`; renomear é breaking change.
- Anotações: `readOnlyHint` (todas as leituras), `destructiveHint` (as 6 mutantes),
  `idempotentHint` (leituras + `set_playlist_details`).
- Transportes: `POST /mcp` (JSON ou SSE conforme `Accept`, sessão via `Mcp-Session-Id`),
  `DELETE /mcp`, `GET /mcp` → 405 com `Allow`, e `euterpe mcp --stdio` (stdout = **só**
  protocolo; logs em stderr).
- Métodos: `initialize` (whitelist 2025-06-18/2025-03-26/2024-11-05, `listChanged:false`), `ping`,
  `tools/list`, `tools/call`, `resources/list|read` (`euterpe://playlists`,
  `euterpe://currently-playing`), `prompts/list|get` (`euterpe://curate-playlist`).
- Contrato de resultado: sucesso `content:[{type:"text",text:<json>}]`; falha
  `{isError:true,...}`; método desconhecido `-32601`; **tool desconhecida nunca é throw**.
- **Gate de mutação (D3):** `mutation_policy` = `allow` (default) | `confirm` | `deny`, com
  `mutation_allowlist` opcional. Snapshot **sempre** antes de mutar (inclusive em `allow`) e o
  resultado carrega `{snapshot_id, undo_hint:"spotify_undo_last_mutation"}`.
  `spotify_undo_last_mutation` é exposto no MCP — é o cinto de segurança do default permissivo.

## Fase 4 — Loop LLM nativo + providers

- `llm/canonical.rs` (tipos + trait), `llm/sse.rs` (parser tolerante a chunk cortado no meio de um
  `data:`), `llm/prompts.rs` (C7/C8/C9), `llm/loop.rs` (paridade com `runAgentLoop`),
  `llm/suggestions.rs`, `llm/adapters/{openai_compat,anthropic,gemini,ollama}`.
- **Portabilidade:** `Wire` é o único switch — adicionar provider é adicionar preset em
  `config.rs`, nunca um `if` no loop. `reasoning_content` (DeepSeek) é campo de adapter e **nunca**
  volta no histórico. `response_format: json_object` é capability; onde falta, vale o parser
  tolerante do C8. 429 falha rápido (não dorme o `Retry-After`).
- **Degradação:** 2 `rate_limited` consecutivos ⇒ `forceAnswer` ⇒ chamada **sem tools**; todos os
  `tool_calls` do lote ainda recebem mensagem `tool` (senão a API devolve 400); `chat.done` é
  **sempre** emitido. Provado em `tests/llm_loop_degrade.rs`.
- **Providers e chaves:** `GET /providers` (nunca devolve chave — só `hasKey`),
  `POST /providers` (upsert + chave), `DELETE /providers/:id`, `GET /models`,
  `POST /providers/test` (testa **antes** de persistir a chave; devolve latência/erro
  classificado). Back-compat: `DEEPSEEK_API_KEY` / `LLM_BASE_URL` / `LLM_CHAT_MODEL` continuam
  valendo.

## Fase 5 — Exe único, autostart, sem Docker

- `euterpe --ensure` (idempotente, compara `app:"euterpe"` no `/health`), `serve` com guarda de
  porta, `install-startup` (atalho `.lnk` via PowerShell/WScript) e `tools/install-startup.ps1`.
- **`web_search` sem Docker:** cadeia `SearXNG (se configurado) → Brave (chave) → Tavily (chave) →
  DuckDuckGo HTML` (parser próprio, sem regex dinâmica, testado com fixture).
- **Cover:** `sharp` → `image` (puro Rust). P4 fechada: `tests/cover.rs` prova JPEG ≤256 KB válido,
  proporção preservada, PNG de entrada aceito, e `cover_too_large` em vez de arquivo quebrado.
- `docker-compose.yml` movido para `searxng/` e documentado como **opcional**.

## Fase 6 — UI

- Bundle com **esbuild** (`app/build.mjs` → `app/euterpe-app/dist/index.js`).
- `index.js` reduzido a bootstrap; UI dividida em `lib/{daemon,i18n}.js` e
  `ui/{chat,settings,mcp-panel,markdown,sessions}.js` (markdown/chips/markdown movidos verbatim).
- Painel de setup (providers/modelos/chaves + "testar" + toggles) e painel **MCP** com os 3
  snippets copiáveis.
- `install.mjs` passou a fazer build, copiar o bundle, copiar o exe, registrar o autostart e
  migrar o banco do Node (sem sobrescrever).

## Fase 7 — Cutover e docs

- `PLAN.md` (§1 com D2/D5/D6), `README.md`, `app/README.md`, `core/README.md` (novo) e este
  `CHANGES.md` refletem o estado real. Nenhum caminho aponta para `npm run dev`.
- **`agent/` NÃO foi movido para `legacy/agent-node/`** — ver "Desvios" abaixo.

## Gates de validação (todos com exit 0)

```
cd core && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
         → 258 testes: 124 unit + 134 de integração (18 binários de teste)
node --check app/euterpe-extension/euterpe.js          (e todos os 12 arquivos JS da UI)
cd app && node build.mjs                               → bundle 89,9 KiB
cd agent && npx tsc --noEmit && npm test               → 14/14
node app/install.mjs                                   → mod + daemon + autostart instalados
tools/smoke-daemon.ps1                                 → 24/24
tools/smoke-bridge.mjs                                 → 14/14
```

## Desvios do plano (e por quê)

| Item do plano | Feito | Motivo |
|---|---|---|
| `reqwest` com `rustls-tls` | `native-tls` (SChannel) | `rustls` 0.23 puxa `aws-lc-rs`, que precisa de **cmake + nasm**; sem impacto no contrato HTTP |
| `keyring` Windows para as chaves | `data/secrets.json` com ACL restrita (`icacls`) + fallback por env | evita a árvore `windows-sys`; a API pública só expõe `hasKey` |
| catálogo e prompts escritos à mão em Rust | **gerados** como asset JSON do Node | paridade por construção (D5); a *lógica* (loop, gates, parsers, trim, sugestões) é Rust e testada contra as fixtures |
| `core/src/http/mcp.rs` | `core/src/mcp/http.rs` | deixa o servidor MCP autocontido (transporte junto do protocolo) |
| `agent/` → `legacy/agent-node/` | mantido em `agent/` | (a) o flip da Fase 2 precisa do Node vivo como upstream; (b) `export-goldens.mjs` depende de `../dist` — mover quebraria o gerador de goldens. **Para mover depois:** `git mv agent legacy/agent-node` e ajustar os `resolve(__dirname, "..", "dist", …)` em `legacy/agent-node/tools/export-goldens.mjs` |
| `Tastedive` como fonte de similares | lastfm + deezer mantidos; tastedive só como chave configurável | comportamento idêntico ao Node (ele também não chama a TasteDive hoje) |
| `profile.release` com `strip = true` + `lto = true` | `strip = false` + `lto = "thin"` | o binário *stripped* de 5 MB disparou o ML do Defender como `Trojan:Win32/Bearfoos.A!ml` e teve a execução bloqueada (P17) |
| testes de wire com `wiremock` para streaming fragmentado | `wiremock` para tudo **exceto** os dois casos de chunk fatiado, que usam um servidor TCP mínimo com `Transfer-Encoding: chunked` no próprio teste | o `wiremock` 0.6 entrega o corpo em **um único chunk** (`Full<Bytes>`), então não consegue cortar no meio de uma linha `data:` de forma determinística — o teste alternativo prova mais, não menos |

## Achado real do gate de replay (D6)

O corpus revelou `get_audio_features_bulk` sendo chamada pelo modelo — e **essa tool não existe em
`agent/src/tools/defs.ts`** (só há uma *label* i18n para ela). Ou seja: já era `unknown_tool:<n>` no
Node, e continua sendo aqui. O teste de replay agora carrega uma allowlist explícita
(`LEGACY_HALLUCINATED`) e **falha** se o nome entrar no catálogo sem decisão registrada. Nada a
corrigir — mas era o tipo de divergência que o gate existia para encontrar.

## Validação ao vivo (nesta máquina, ao final da implementação)

| Evidência | Resultado |
|---|---|
| `tools/smoke-daemon.ps1` (daemon isolado, porta 8399, dados em temp) | **24/24** checagens — `/health` com `app:"euterpe"`, MCP `tools/list` = 36, `/probe` 503, PUT `/settings`, `/providers` sem chave, SSE `/chat` com `event: done`, 2ª instância idempotente |
| `tools/smoke-bridge.mjs` (bridge WS real na 8337) | **14/14** checagens — handshake inválido fecha **1008**, `hello.ok`, `ping/pong`, mensagem inválida não derruba, `chat.send`→`chat.done`, `chat.clear`→`chat.cleared` |
| Extensão **real** no Spotify **real** | `INFO euterpe::ws: cliente autenticado locale=pt-br` (3×) — o mod conectou no `euterpe.exe` sem uma linha de mudança na extensão |
| `node app/install.mjs` | exit 0 — bundle (89,9 KiB) + manifest + extensão em `<spicetify>/…`, `spicetify apply` OK, atalho de Startup criado, snippets de MCP impressos |
| SHA-1 das **3 cópias** da extensão | idênticos (`846FBE49…`) — o problema de "alterei e não pegou" está resolvido |
| Banco migrado | `agent/data/euterpe.db` → `%APPDATA%\euterpe\euterpe.db` (65536 bytes, mesmo tamanho); o daemon abriu e criou WAL sem erro |

**Ainda não validado ao vivo:** uma resposta real de LLM (o daemon não tem chave de provider
configurada — ver P18) e o `CHAT_UPSTREAM` com o Node (P9).

## Achados de execução (bugs reais corrigidos durante a validação)

1. **Dois testes escreviam na casa do usuário.** `Config::from_sources` materializava o
   `ws-secret` (gravando em `%APPDATA%\euterpe`) e `persist_provider` gravava `config.json` no
   caminho global. Corrigido: `from_sources` ficou **puro** (o segredo só é resolvido em
   `Config::load()`) e `persist_provider` passa a usar `state.cfg.data_dir`. O resíduo do teste
   (`providers` com um `meu-vllm`) foi limpo do `config.json` real.
2. **`install.mjs` não achava o exe.** Ele só olhava `core/target/release/`, mas neste host o
   alvo é `x86_64-pc-windows-gnu`. Agora tenta os dois caminhos.
3. **`install.mjs` morria com `EBUSY`** ao copiar o exe com o daemon em execução (Windows trava o
   arquivo). Agora avisa, **não aborta** e segue registrando o autostart.
4. **Falso-positivo do Defender.** O exe com `strip = true` foi detectado como
   `Trojan:Win32/Bearfoos.A!ml` e teve a execução bloqueada (inclusive na cópia em `%APPDATA%` e no
   atalho de Startup), e depois também no `target/`. Perfil de release mudado para
   `strip = false` + `lto = "thin"` (13,5 MB, com símbolos) e a execução voltou a funcionar.
   Ver **P17**.

## Pendências e pontos de ajuste

| # | Pendência | Tipo | Como fechar |
|---|---|---|---|
| P8 | **Validação ao vivo com o Spotify** | operacional | **parcialmente fechada**: a extensão conecta no daemon e o bridge responde (ver "Validação ao vivo"). Falta conversar no chat com um provider configurado |
| P9 | **`CHAT_UPSTREAM` nunca foi exercitado com o Node de verdade** | prova | `$env:CHAT_UPSTREAM='ws://127.0.0.1:8338/ws'` no daemon + `cd agent && npm run dev` |
| P10 | **`runtime.node` do probe** (decide o plano A do autostart) | medição | abrir o mod no Spotify e ler `%APPDATA%\euterpe\probes\probe-*.json` (o nó `runtime` já é gravado) |
| P11 | **Chamada real a cada provider** (4 wires) | prova | `POST /providers/test` com uma chave de cada (os testes de wire usam mocks/`wiremock`) |
| P12 | **Cancelamento do SSE** — o botão stop corta o fetch no cliente, mas o loop do daemon segue até o fim | melhoria | propagar um `CancellationToken` da rota `/chat` para `ChatDeps` |
| P13 | **Texto streamado vs. `trimFinal`** — no caminho SSE o cliente vê o texto completo (sem o corte de 4000) | comportamento intencional | documentado; se quiser paridade estrita, cortar também no stream |
| P14 | **Keyring nativo** em vez de arquivo+ACL | hardening | trocar `core/src/secrets.rs` por `keyring` quando a árvore de deps for aceitável |
| P15 | **`agent/` promovido a `legacy/`** | organização | ver a linha correspondente em "Desvios" |
| P16 | Autostart por spawn na extensão (plano A) só depois de P10 | medição | implementar `spawnAvailable` como caminho do handshake |
| P17 | **Falso-positivo do antivírus** — `Trojan:Win32/Bearfoos.A!ml` no binário não assinado; a mitigação aplicada (`strip = false`) resolveu aqui, mas o download de um release para outra máquina pode repetir | ambiente | com admin: `Add-MpPreference -ExclusionPath "$env:APPDATA\euterpe"` (e para `core\target` em dev) ou "Permitir no dispositivo" no Windows Security; a alternativa de longo prazo é assinar o binário |
| P18 | **Chave de provider não é herdada do `agent/.env`** — o agente Node usava `dotenv`; o daemon lê env + `config.json`, e a chave se cadastra pelo painel (`POST /providers`) | migração | abrir o painel de setup do Euterpe no Spotify e colar a chave (ou exportar `DEEPSEEK_API_KEY` antes de subir o daemon). Um leitor de `.env` opcional no data dir cairia bem, mas ficou de fora por ser escopo novo |
| P19 | **`/probe` e `/chat` do modo nativo não publicam os `tool.call` no SSE** — no modo nativo a UI vê `status:"tool"` com o label, não os args (`CHAT_UPSTREAM` publica) | melhoria | publicar `tool.call` no sink do SSE dentro do loop |

## Contratos aditivos que entraram nos docs canônicos (P5)

- `/health` ganhou `app:"euterpe"`, `version`, `clients`, `upstream`;
- `/config` ganhou `app`, `clients`;
- código novo **`client_offline`** (fail-closed quando não há extensão viva);
- rotas novas: `POST /chat` (SSE), `GET/POST/DELETE /mcp`, `GET/POST /providers`,
  `DELETE /providers/:id`, `GET /models`, `POST /providers/test`, `GET/PUT /settings`;
- eventos SSE: `status`, `stream`, `tool`, `proposal`, `cleared`, `done`, `error`;
- i18n: 2 chaves novas no daemon (`status.clientOffline`, `fallback.noApiKeyRust`) — o teste de
  paridade exige que **só** essas duas existam além do golden do Node.

---

# v1 — auditoria i18n / prompts / clean code

Documentação da auditoria, das mudanças pedidas e do plano de implementação da refatoração
"i18n + comentários/prompts em inglês + clean code".

## Mudanças pedidas

1. Usar múltiplos agentes para ajudar a resolver os problemas.
2. Evitar textos de resposta pré-escritos fixos ao máximo; onde o fallback é inevitável, passá-lo
   pelo sistema de locale (ponto 3).
3. Sistema de locale para todo texto de interface: **en** (default) e **pt-br**, resolvido da
   configuração do Spotify.
4. Todo prompt engineering / diretriz de modelo em **inglês**; todos os comentários de código em
   **inglês**.
5. Revisão de clean code seguindo boas práticas.

## Achados da auditoria

### i18n

Todo texto de interface estava fixo em português do Brasil:

| Camada | Strings PT fixas |
|---|---|
| `app/euterpe-app/index.js` | Toda a cópia da UI (botões, status, estado vazio, placeholder, erro, subtítulo do header, fallback de título de sessão) |
| `app/euterpe-extension/euterpe.js` | "agente desconectado", `tool_nao_implementada`, strings de debug |
| `agent/src/*.ts` | `TOOL_LABELS`, detalhes de status ("Analisando…"), respostas de fallback, títulos de proposta do `summarize()`, "mensagem inválida", logs |

O fluxo de locale já existia parcialmente: a extensão lê `Spicetify.Locale.getLocale()` e o envia
ao agente no handshake `hello` (`locale`). Faltava um dicionário `en`/`pt-br` com um helper
`t(key)` em cada camada, com `en` como default.

### Prompts em português chegando ao modelo

- `FORCE_ANSWER_MSG` (instrução de sistema injetada em rate-limit) — reescrita em inglês.
- Mensagem de contexto do roteamento (`Agora tocando: …`) — reescrita para `Now playing: …`.
- Dois fragmentos em português dentro de `SUGGESTIONS_PROMPT` — reescritos.
- `LANGUAGE_RULE` passou a ser dirigida pelo locale: o modelo responde em inglês (default) ou
  português do Brasil conforme o locale do Spotify.
