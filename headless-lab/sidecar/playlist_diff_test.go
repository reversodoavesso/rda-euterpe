package main

import (
	"math/rand"
	"reflect"
	"slices"
	"strconv"
	"testing"
	"time"
)

func applyDiff(current []string, d playlistDiff) []string {
	w := append([]string{}, current...)
	for _, r := range d.Removes {
		w = slices.Delete(w, r.From, r.From+r.Length)
	}
	for _, m := range d.Moves {
		block := slices.Clone(w[m.From : m.From+m.Length])
		w = slices.Insert(slices.Delete(w, m.From, m.From+m.Length), m.To, block...)
	}
	for _, a := range d.Adds {
		w = slices.Insert(w, a.At, a.URIs...)
	}
	return w
}

func TestDiffReachesTargetForRandomPlaylists(t *testing.T) {
	random := rand.New(rand.NewSource(7))
	for round := 0; round < 20000; round++ {
		make := func() []string {
			out := []string{}
			for n := random.Intn(12); n > 0; n-- {
				out = append(out, strconv.Itoa(random.Intn(8)))
			}
			return out
		}
		current, target := make(), make()
		d := planPlaylistDiff(current, target)
		if got := applyDiff(current, d); !reflect.DeepEqual(got, target) {
			t.Fatalf("%v -> %v gave %v with %+v", current, target, got, d)
		}
		// Never removes a track that is then added back.
		removed := map[string]bool{}
		for _, r := range d.Removes {
			for _, uri := range current[r.From : r.From+r.Length] {
				removed[uri] = true
			}
		}
		for _, a := range d.Adds {
			for _, uri := range a.URIs {
				if removed[uri] {
					t.Fatalf("%v -> %v removed and added %s", current, target, uri)
				}
			}
		}
		for _, m := range d.Moves {
			if m.To >= m.From {
				t.Fatalf("ambiguous move %+v", m)
			}
		}
	}
}

func TestDiffIsMinimal(t *testing.T) {
	for _, c := range []struct {
		name            string
		current, target []string
		want            playlistDiff
	}{
		{"no change", []string{"a", "b"}, []string{"a", "b"}, playlistDiff{}},
		{"last to first", []string{"a", "b", "c", "d"}, []string{"d", "a", "b", "c"}, playlistDiff{Moves: []diffMove{{3, 1, 0}}, Moved: 1}},
		{"first to last", []string{"a", "b", "c", "d"}, []string{"b", "c", "d", "a"}, playlistDiff{Moves: []diffMove{{1, 3, 0}}, Moved: 1}},
		{"swap one track", []string{"a", "b", "c"}, []string{"a", "x", "c"}, playlistDiff{Removes: []diffRange{{1, 1}}, Adds: []diffAdd{{1, []string{"x"}}}, Removed: 1, Added: 1}},
		{"drop the right duplicate", []string{"a", "b", "a"}, []string{"b", "a"}, playlistDiff{Removes: []diffRange{{0, 1}}, Removed: 1}},
	} {
		if got := planPlaylistDiff(c.current, c.target); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %+v", c.name, got)
		}
	}
}

func TestDiffHandlesLargePlaylists(t *testing.T) {
	current := []string{}
	for i := 0; i < 10000; i++ {
		current = append(current, strconv.Itoa(i))
	}
	target := append([]string{}, current...)
	rand.New(rand.NewSource(1)).Shuffle(len(target), func(i, j int) { target[i], target[j] = target[j], target[i] })
	// No time limit here: the image build runs this under slow ARM64 emulation.
	start := time.Now()
	d := planPlaylistDiff(current, target)
	t.Log("planned in", time.Since(start))
	if !reflect.DeepEqual(applyDiff(current, d), target) {
		t.Fatal("large shuffle did not reach the target")
	}
}
