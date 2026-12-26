// Package areas groups tables that belong together and picks the ones to read first.
package areas

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"unicode"

	"github.com/0xrnp/groundplan/internal/model"
	"github.com/0xrnp/groundplan/internal/words"
)

const (
	smallest  = 3  // An area with fewer tables joins its closest neighbour.
	startSize = 10 // How many tables the reading order suggests.
	perArea   = 2  // At most this many of them from one area, so it covers the whole database.

	hubBonus    = 2.6
	hubFrom     = 3   // A table that this many others point to can name its area.
	theme       = 0.4 // The share of tables a word has to cover to be what the area is about.
	longestName = 34  // Two themes in a longer name than this do not fit a small room.
	otherName   = "Other tables"
	onlyName    = "All tables"
)

// Assign fills in the areas, each table's area, and the reading order. The result depends only
// on the schema and the previous areas, so the same input always gives the same map.
//
// Tables that were on the previous map stay where they were. Grouping afresh can move half the
// tables because of one new column, and nobody can learn a map that keeps changing.
func Assign(s *model.Schema, previous []model.Area) {
	g := build(s)
	if len(previous) > 0 {
		s.Areas = g.keep(previous)
	} else {
		s.Areas = g.groupAfresh([]model.Area{})
	}
	// Alone, there is nothing for them to be other than. Any other name is one that someone chose.
	for i := range s.Areas {
		if a := &s.Areas[i]; a.Name == otherName || a.Name == onlyName {
			a.Name = otherName
			if len(s.Areas) == 1 {
				a.Name = onlyName
			}
		}
	}
	pointedBy := incoming(s)
	index := map[string]*model.Table{}
	for i := range s.Tables {
		index[s.Tables[i].ID] = &s.Tables[i]
	}
	for _, a := range s.Areas {
		sort.Slice(a.Tables, func(i, j int) bool {
			x, y := a.Tables[i], a.Tables[j]
			if pointedBy[x] != pointedBy[y] {
				return pointedBy[x] > pointedBy[y]
			}
			return x < y
		})
		for _, id := range a.Tables {
			index[id].Area = a.ID
		}
	}
	s.StartHere = startHere(s, pointedBy)
}

// keep updates the previous areas: dropped tables leave, and each new table joins the area it is
// linked to most. Names and order stay, so an area someone renamed keeps that name.
func (g *graph) keep(previous []model.Area) []model.Area {
	const nowhere = -1
	home := map[string]int{}
	for i, a := range previous {
		for _, id := range a.Tables {
			home[id] = i
		}
	}
	where := make([]int, len(g.s.Tables))
	for i := range g.s.Tables {
		where[i] = nowhere
		if a, ok := home[g.s.Tables[i].ID]; ok {
			where[i] = a
		}
	}
	// A new table may only be linked to another new one, so repeat until nothing more settles.
	for settled := true; settled; {
		settled = false
		for i := range where {
			if where[i] != nowhere {
				continue
			}
			pull := map[int]float64{}
			for _, j := range sortedInts(g.edges[i]) {
				if where[j] != nowhere {
					pull[where[j]] += g.edges[i][j]
				}
			}
			best := 0.0
			for _, a := range sortedInts(pull) {
				if pull[a] > best {
					where[i], best, settled = a, pull[a], true
				}
			}
		}
	}

	g.placeViews(where, nowhere)

	out := make([]model.Area, len(previous))
	for i, a := range previous {
		out[i] = model.Area{ID: a.ID, Name: a.Name}
	}
	// New tables that only know each other, such as a new feature's, make areas of their own.
	var fresh model.Schema
	isNew := map[string]bool{}
	for i, a := range where {
		if a == nowhere {
			fresh.Tables = append(fresh.Tables, g.s.Tables[i])
			isNew[g.s.Tables[i].ID] = true
		} else {
			out[a].Tables = append(out[a].Tables, g.s.Tables[i].ID)
		}
	}
	out = slices.DeleteFunc(out, func(a model.Area) bool { return len(a.Tables) == 0 })
	if len(fresh.Tables) == 0 {
		return out
	}
	for _, r := range g.s.Relations {
		if isNew[r.From] && isNew[r.To] {
			fresh.Relations = append(fresh.Relations, r)
		}
	}
	return build(&fresh).groupAfresh(out)
}

func areaID(name string) string { return strings.Join(words.Split(name), "-") }

// groupAfresh works out areas for every table in g and adds them to the ones given.
func (g *graph) groupAfresh(areas []model.Area) []model.Area {
	const nowhere = -1
	group := g.absorbSmall(g.communities())
	size := map[int]int{}
	for _, c := range group {
		size[c]++
	}
	for i, c := range group {
		if g.s.Tables[i].IsView() || size[c] < smallest {
			group[i] = nowhere // Views follow the tables; the few that are left over go together.
		}
	}
	if len(size) == 1 && len(areas) == 0 { // A database this small is one area.
		clear(group)
	}
	g.placeViews(group, nowhere)
	members := map[int][]int{}
	for i, c := range group {
		members[c] = append(members[c], i)
	}
	pointedBy := incoming(g.s)
	var groups [][]int
	var loose []int
	for _, c := range sortedInts(members) {
		m := members[c]
		if c == nowhere {
			loose = append(loose, m...)
			continue
		}
		// The table that others point to most names the area.
		sort.SliceStable(m, func(i, j int) bool {
			return pointedBy[g.s.Tables[m[i]].ID] > pointedBy[g.s.Tables[m[j]].ID]
		})
		groups = append(groups, m)
	}
	sort.SliceStable(groups, func(i, j int) bool { return len(groups[i]) > len(groups[j]) })

	used, ids := map[string]bool{otherName: true}, map[string]int{}
	for i, a := range areas {
		used[a.Name], ids[a.ID] = true, i
	}
	add := func(name string, tables []int) {
		id := areaID(name)
		at, taken := ids[id]
		if !taken || name != otherName {
			for n := 2; taken; n++ { // A renamed area keeps its old ID, which a new one may want.
				id = fmt.Sprintf("%s-%d", areaID(name), n)
				_, taken = ids[id]
			}
			at = len(areas)
			ids[id] = at
			areas = append(areas, model.Area{ID: id, Name: name})
		}
		for _, t := range tables {
			areas[at].Tables = append(areas[at].Tables, g.s.Tables[t].ID)
		}
	}
	namer := newNamer(g.s)
	for _, m := range groups {
		name := namer.name(m, used, pointedBy)
		used[name] = true
		add(name, m)
	}
	if len(loose) > 0 {
		add(otherName, loose)
	}
	return areas
}

// incoming counts the different tables that point to each table.
func incoming(s *model.Schema) map[string]int {
	seen := map[string]bool{}
	n := map[string]int{}
	for _, r := range s.Relations {
		if k := r.From + ">" + r.To; r.From != r.To && !seen[k] {
			seen[k] = true
			n[r.To]++
		}
	}
	return n
}

func startHere(s *model.Schema, pointedBy map[string]int) []model.Start {
	order := make([]*model.Table, len(s.Tables))
	for i := range s.Tables {
		order[i] = &s.Tables[i]
	}
	sort.SliceStable(order, func(i, j int) bool { return pointedBy[order[i].ID] > pointedBy[order[j].ID] })
	taken := map[string]int{}
	out := []model.Start{}
	for _, t := range order {
		n := pointedBy[t.ID]
		if n < 2 || len(out) == startSize {
			break
		}
		if taken[t.Area] == perArea {
			continue
		}
		taken[t.Area]++
		out = append(out, model.Start{Table: t.ID, Reason: fmt.Sprintf("%d tables point to it", n)})
	}
	return out
}

type graph struct {
	s     *model.Schema
	edges []map[int]float64
}

// nameWords splits a table name, without a single letter that marks a kind of table: p_ci_builds
// belongs with ci_runners.
func nameWords(name string) []string {
	p := words.Split(name)
	for len(p) > 1 && len(p[0]) == 1 {
		p = p[1:]
	}
	return p
}

func (g *graph) index() map[string]int {
	at := map[string]int{}
	for i := range g.s.Tables {
		at[g.s.Tables[i].ID] = i
	}
	return at
}

// placeViews puts every view that has no group with most of what it reads. A set of views named
// alike, such as exports_*, is no area of its own: each one is about the tables behind it.
func (g *graph) placeViews(group []int, none int) {
	at := g.index()
	for settled := true; settled; { // Again, for views that read views.
		settled = false
		for i := range g.s.Tables {
			if !g.s.Tables[i].IsView() || group[i] != none {
				continue
			}
			votes := map[int]float64{}
			for _, src := range g.s.Tables[i].ReadsFrom {
				if j, ok := at[src]; ok && group[j] != none {
					votes[group[j]]++
					// Of equal claims, exports_invoices goes to invoices.
					if sharesName(g.s.Tables[i].Name, g.s.Tables[j].Name) {
						votes[group[j]] += 1.5
					}
				}
			}
			best := 0.0
			for _, c := range sortedInts(votes) {
				if votes[c] > best {
					group[i], best, settled = c, votes[c], true
				}
			}
		}
	}
}

// sharesName reports whether the whole name of the table is part of the view's name.
func sharesName(view, table string) bool {
	v, t := "_"+words.Key(words.Split(view))+"_", "_"+words.Key(words.Split(table))+"_"
	return strings.Contains(v, t)
}

func (g *graph) link(a, b int, w float64) {
	if a != b {
		g.edges[a][b] += w
		g.edges[b][a] += w
	}
}

func build(s *model.Schema) *graph {
	g := &graph{s: s, edges: make([]map[int]float64, len(s.Tables))}
	index := g.index()
	for i := range s.Tables {
		g.edges[i] = map[int]float64{}
	}
	pointedBy := incoming(s)
	// A possible relation is too much of a guess to decide where a table belongs.
	weight := map[model.Certainty]float64{model.Declared: 1, model.Confirmed: 1, model.Likely: 0.7}
	for _, r := range s.Relations {
		// Everything points to users, so that says little about what belongs together.
		if weight[r.Certainty] == 0 {
			continue
		}
		g.link(index[r.From], index[r.To], weight[r.Certainty]/math.Sqrt(float64(max(1, pointedBy[r.To]))))
	}
	// Tables whose names start alike usually belong together: ci_builds, ci_runners.
	for _, size := range []int{1, 2} {
		alike := map[string][]int{}
		for i := range s.Tables {
			if p := nameWords(s.Tables[i].Name); len(p) >= size && !s.Tables[i].IsView() {
				k := s.Tables[i].Schema + "." + words.Key(p[:size])
				alike[k] = append(alike[k], i)
			}
		}
		for _, k := range sortedKeys(alike) {
			m := alike[k]
			if len(m) < 2 || len(m) > max(smallest, len(s.Tables)*3/10) {
				continue // A prefix that most tables share groups nothing.
			}
			hub := m[0]
			for _, i := range m {
				if len(s.Tables[i].Name) < len(s.Tables[hub].Name) {
					hub = i
				}
			}
			for _, i := range m {
				g.link(hub, i, 0.8)
			}
		}
	}
	return g
}

func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func sortedInts[V any](m map[int]V) []int {
	out := make([]int, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Ints(out)
	return out
}

// communities is the Louvain method: move each node to the neighbouring group that raises
// modularity most, then treat every group as one node and repeat until nothing moves.
func (g *graph) communities() []int {
	group := make([]int, len(g.edges))
	for i := range group {
		group[i] = i
	}
	edges := g.edges
	self := make([]float64, len(edges))
	for {
		moved, local := onePass(edges, self)
		if !moved {
			return group
		}
		ids := map[int]int{}
		for _, c := range local {
			if _, ok := ids[c]; !ok {
				ids[c] = len(ids)
			}
		}
		for i := range group {
			group[i] = ids[local[group[i]]]
		}
		next, nextSelf := make([]map[int]float64, len(ids)), make([]float64, len(ids))
		for i := range next {
			next[i] = map[int]float64{}
		}
		for a := range edges {
			ca := ids[local[a]]
			nextSelf[ca] += self[a]
			for _, b := range sortedInts(edges[a]) {
				if cb := ids[local[b]]; ca == cb {
					nextSelf[ca] += edges[a][b]
				} else {
					next[ca][cb] += edges[a][b]
				}
			}
		}
		edges, self = next, nextSelf
	}
}

func onePass(edges []map[int]float64, self []float64) (moved bool, group []int) {
	n := len(edges)
	group = make([]int, n)
	degree, total := make([]float64, n), make([]float64, n)
	var sum float64
	neighbours := make([][]int, n)
	for i := range edges {
		group[i] = i
		neighbours[i] = sortedInts(edges[i])
		degree[i] = self[i]
		for _, j := range neighbours[i] {
			degree[i] += edges[i][j]
		}
		total[i] = degree[i]
		sum += degree[i]
	}
	if sum == 0 {
		return false, group
	}
	for changed := true; changed; {
		changed = false
		for i := range edges {
			to := map[int]float64{}
			for _, j := range neighbours[i] {
				to[group[j]] += edges[i][j]
			}
			old := group[i]
			total[old] -= degree[i]
			best, bestGain := old, to[old]-total[old]*degree[i]/sum
			for _, c := range sortedInts(to) {
				if gain := to[c] - total[c]*degree[i]/sum; gain > bestGain+1e-9 {
					best, bestGain = c, gain
				}
			}
			total[best] += degree[i]
			if best != old {
				group[i], changed, moved = best, true, true
			}
		}
	}
	return moved, group
}

// absorbSmall moves the tables of a very small group to the group they are linked to most.
func (g *graph) absorbSmall(group []int) []int {
	size := map[int]int{}
	for _, c := range group {
		size[c]++
	}
	out := append([]int(nil), group...)
	for i, c := range group {
		if size[c] >= smallest {
			continue
		}
		pull := map[int]float64{}
		for a, ca := range group {
			if ca == c {
				for _, b := range sortedInts(g.edges[a]) {
					if size[group[b]] >= smallest {
						pull[group[b]] += g.edges[a][b]
					}
				}
			}
		}
		best := 0.0
		for _, to := range sortedInts(pull) {
			if pull[to] > best {
				out[i], best = to, pull[to]
			}
		}
	}
	return out
}

type namer struct {
	s     *model.Schema
	terms [][]string        // Per table: the singular words and word pairs in its name.
	total map[string]int    // Tables using each term.
	shown map[string]string // Each term as a table spells it, plural when one does.
}

// weak words never name an area by themselves.
var weak = map[string]bool{
	"a": true, "and": true, "applied": true, "by": true, "for": true, "from": true, "in": true, "is": true,
	"management": true, "new": true, "of": true, "old": true, "on": true, "pending": true, "protected": true,
	"tbl": true, "temp": true, "tmp": true, "to": true, "with": true,
}

func newNamer(s *model.Schema) *namer {
	n := &namer{s: s, terms: make([][]string, len(s.Tables)), total: map[string]int{}, shown: map[string]string{}}
	for i := range s.Tables {
		p := nameWords(s.Tables[i].Name)
		seen := map[string]bool{}
		for size := 1; size <= 2; size++ {
			for at := 0; at+size <= len(p); at++ {
				k := words.Key(p[at : at+size])
				if spelled := strings.Join(p[at:at+size], " "); len(spelled) > len(n.shown[k]) {
					n.shown[k] = spelled
				}
				if seen[k] || size == 1 && (len(k) < 2 || strings.Trim(k, "0123456789") == "") ||
					weak[p[at]] || weak[p[at+size-1]] {
					continue
				}
				seen[k] = true
				n.terms[i] = append(n.terms[i], k)
				n.total[k]++
			}
		}
	}
	return n
}

// name finds what most of these tables are about: a word their names share, or when they share
// little, the one or two tables that the others depend on. The first table is the most used one.
func (n *namer) name(tables []int, used map[string]bool, pointedBy map[string]int) string {
	if own := slices.DeleteFunc(slices.Clone(tables), func(t int) bool { return n.s.Tables[t].IsView() }); len(own) > 0 {
		tables = own
	}
	first, covered := n.best(tables, nil, used)
	share := float64(len(covered)) / float64(len(tables))
	if share < theme {
		if name := n.afterHubs(tables, pointedBy); name != "" && !used[name] {
			return name
		}
	}
	if first == "" {
		return n.fallback(tables, used)
	}
	name := n.show(first)
	if share < 0.5 {
		second, more := n.best(tables, covered, nil)
		if both := name + " and " + lowerFirst(n.show(second)); second != "" && !shareWord(first, second) &&
			float64(len(more)) >= 0.15*float64(len(tables)) && len(both) <= longestName {
			name = both
		}
	}
	if used[name] {
		return n.fallback(tables, used)
	}
	return name
}

// afterHubs names an area after its most used table, and the next one when it matters about as much.
func (n *namer) afterHubs(tables []int, pointedBy map[string]int) string {
	at := func(i int) (key string, uses int) {
		if i >= len(tables) {
			return "", 0
		}
		t := &n.s.Tables[tables[i]]
		return words.Key(nameWords(t.Name)), pointedBy[t.ID]
	}
	first, uses := at(0)
	if uses < hubFrom {
		return ""
	}
	name := n.show(first)
	if second, more := at(1); more >= hubFrom && more*3 >= uses && !shareWord(first, second) {
		if both := name + " and " + lowerFirst(n.show(second)); len(both) <= longestName {
			return both
		}
	}
	return name
}

func shareWord(a, b string) bool {
	for _, w := range strings.Split(a, "_") {
		if slices.Contains(strings.Split(b, "_"), w) {
			return true
		}
	}
	return false
}

// best finds the term that covers the most of these tables while being rare elsewhere.
func (n *namer) best(tables []int, skip map[int]bool, used map[string]bool) (string, map[int]bool) {
	in := map[string]int{}
	for _, t := range tables {
		if !skip[t] {
			for _, k := range n.terms[t] {
				in[k]++
			}
		}
	}
	best, bestScore := "", 0.0
	for _, k := range sortedKeys(in) {
		if in[k] < 2 || used[n.show(k)] {
			continue
		}
		score := float64(in[k]) / float64(len(tables)) * math.Sqrt(float64(in[k])/float64(n.total[k]))
		if strings.Contains(k, "_") {
			score *= 1.15 // "Merge requests" says more than "Merge".
		}
		if skip == nil && k == words.Key(nameWords(n.s.Tables[tables[0]].Name)) {
			score *= hubBonus // The table that the others point to is usually what the area is about.
		}
		if score > bestScore {
			best, bestScore = k, score
		}
	}
	covered := map[int]bool{}
	for _, t := range tables {
		for _, k := range n.terms[t] {
			if k == best {
				covered[t] = true
			}
		}
	}
	return best, covered
}

func (n *namer) fallback(tables []int, used map[string]bool) string {
	for _, t := range tables {
		if name := title(strings.Join(nameWords(n.s.Tables[t].Name), " ")); !used[name] {
			return name
		}
	}
	return n.s.Tables[tables[0]].ID
}

func (n *namer) show(term string) string {
	if s, ok := n.shown[term]; ok {
		return title(s)
	}
	return title(strings.ReplaceAll(term, "_", " "))
}

func title(s string) string {
	first, rest, more := strings.Cut(s, " ")
	if letters := []rune(first); len(letters) <= 2 {
		first = strings.ToUpper(first)
	} else {
		first = strings.ToUpper(string(letters[:1])) + string(letters[1:])
	}
	if more {
		return first + " " + rest
	}
	return first
}

func lowerFirst(s string) string {
	letters := []rune(s)
	if len(letters) < 2 || unicode.IsUpper(letters[1]) {
		return s
	}
	return strings.ToLower(string(letters[:1])) + string(letters[1:])
}
