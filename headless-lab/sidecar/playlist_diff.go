package main

import "sort"

// Turns "make the playlist look like this" into the smallest set of edits:
// only surplus tracks are removed, only out-of-place tracks are moved and only
// new tracks are added. Everything else keeps its entry (and its added date).
//
// The edits must be applied in order: Removes, then Moves, then Adds.
// euterpe.js has the same algorithm (planPlaylistDiff).

type diffRange struct{ From, Length int }

// diffMove always moves a block towards the start (To < From). A move towards
// the end is written as moving the block it jumps over, so the result does not
// depend on whether to_index counts the moved items.
type diffMove struct{ From, Length, To int }
type diffAdd struct {
	At   int
	URIs []string
}
type playlistDiff struct {
	Removes               []diffRange // highest position first
	Moves                 []diffMove
	Adds                  []diffAdd // lowest position first
	Removed, Moved, Added int       // tracks, not operations
}

// Bounds the work for playlists that repeat one track hundreds of times.
const maxDiffCandidates = 50

func planPlaylistDiff(current, target []string) playlistDiff {
	positions := map[string][]int{}
	for i, uri := range current {
		positions[uri] = append(positions[uri], i)
	}

	// Longest common subsequence (Hunt–Szymanski): these tracks stay put.
	type match struct{ cur, tgt, prev int }
	matches := []match{}
	tails := []int{}
	for t, uri := range target {
		candidates := positions[uri]
		if len(candidates) > maxDiffCandidates {
			candidates = candidates[:maxDiffCandidates]
		}
		for k := len(candidates) - 1; k >= 0; k-- {
			c := candidates[k]
			at := sort.Search(len(tails), func(i int) bool { return matches[tails[i]].cur >= c })
			prev := -1
			if at > 0 {
				prev = tails[at-1]
			}
			matches = append(matches, match{c, t, prev})
			if at == len(tails) {
				tails = append(tails, len(matches)-1)
			} else {
				tails[at] = len(matches) - 1
			}
		}
	}
	source := make([]int, len(target)) // target position -> current position
	for i := range source {
		source[i] = -1
	}
	fixed := make([]bool, len(current))
	kept := make([]bool, len(current))
	if len(tails) > 0 {
		for m := tails[len(tails)-1]; m >= 0; m = matches[m].prev {
			source[matches[m].tgt] = matches[m].cur
			fixed[matches[m].cur], kept[matches[m].cur] = true, true
		}
	}

	// Remaining occurrences of the same track are reused by moving them.
	next := map[string]int{}
	diff := playlistDiff{}
	order := []int{}
	for t, uri := range target {
		if source[t] < 0 {
			list, k := positions[uri], next[uri]
			for k < len(list) && kept[list[k]] {
				k++
			}
			if k < len(list) {
				source[t] = list[k]
				kept[list[k]] = true
				diff.Moved++
				k++
			}
			next[uri] = k
		}
		if source[t] >= 0 {
			order = append(order, source[t])
			continue
		}
		diff.Added++
		if last := len(diff.Adds) - 1; last >= 0 && diff.Adds[last].At+len(diff.Adds[last].URIs) == t {
			diff.Adds[last].URIs = append(diff.Adds[last].URIs, uri)
		} else {
			diff.Adds = append(diff.Adds, diffAdd{At: t, URIs: []string{uri}})
		}
	}

	for end := len(current); end > 0; end-- {
		if kept[end-1] {
			continue
		}
		start := end - 1
		for start > 0 && !kept[start-1] {
			start--
		}
		diff.Removes = append(diff.Removes, diffRange{start, end - start})
		diff.Removed += end - start
		end = start + 1
	}

	work := []int{}
	for i := range current {
		if kept[i] {
			work = append(work, i)
		}
	}
	find := func(id int) int {
		for i, v := range work {
			if v == id {
				return i
			}
		}
		return -1
	}
	for i := 0; i < len(order); {
		if fixed[order[i]] {
			i++
			continue
		}
		dest := 0
		if i > 0 {
			dest = find(order[i-1]) + 1
		}
		from, length := find(order[i]), 1
		for i+length < len(order) && from+length < len(work) && !fixed[order[i+length]] && work[from+length] == order[i+length] {
			length++
		}
		i += length
		move := diffMove{from, length, dest}
		if from < dest {
			move = diffMove{from + length, dest - from - length, from}
		}
		if move.From == move.To || move.Length == 0 {
			continue
		}
		block := append([]int{}, work[move.From:move.From+move.Length]...)
		copy(work[move.To+move.Length:move.From+move.Length], work[move.To:move.From])
		copy(work[move.To:], block)
		diff.Moves = append(diff.Moves, move)
	}
	return diff
}
