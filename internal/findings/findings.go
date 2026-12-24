// Package findings points out what is worth a second look in a database's structure. A wrong hint
// costs more trust than a missing one, so each rule stays quiet when it cannot tell.
package findings

import (
	"cmp"
	"slices"
	"strings"

	"github.com/0xrnp/groundplan/internal/model"
)

func Of(s *model.Schema) []model.Finding {
	out := []model.Finding{}
	for i := range s.Tables {
		t := &s.Tables[i]
		if t.Kind != model.KindTable {
			continue
		}
		if !t.PartitionsIndexed { // Else each partition may have its own key and indexes.
			if len(t.PrimaryKey) == 0 {
				out = append(out, noPrimaryKey(t))
			}
			out = append(out, unindexedKeys(t, s.Relations)...)
		}
		out = append(out, redundantIndexes(t)...)
	}
	return out
}

// noPrimaryKey also names a unique index that already identifies every row, if there is one.
func noPrimaryKey(t *model.Table) model.Finding {
	f := model.Finding{Kind: model.NoPrimaryKey, Table: t.ID}
	for _, ix := range t.Indexes {
		nullable := func(name string) bool {
			c := t.Column(name)
			return c == nil || c.Nullable
		}
		if ix.Unique && !ix.Partial && len(ix.Columns) > 0 && !slices.ContainsFunc(ix.Columns, nullable) &&
			(f.Index == "" || len(ix.Columns) < len(f.Columns)) {
			f.Index, f.Columns = ix.Name, ix.Columns
		}
	}
	return f
}

// unindexedKeys finds foreign keys where Postgres has to read the whole table to find the rows that
// point to a given one.
func unindexedKeys(t *model.Table, relations []model.Relation) []model.Finding {
	var out []model.Finding
	seen := map[string]bool{}
	for _, r := range relations {
		if r.From != t.ID || r.Certainty != model.Declared || seen[strings.Join(r.FromColumns, "\x00")] {
			continue
		}
		seen[strings.Join(r.FromColumns, "\x00")] = true
		f := model.Finding{Kind: model.UnindexedKey, Table: t.ID, Columns: r.FromColumns, To: r.To}
		if !indexed(t, r.FromColumns, &f.Index) {
			out = append(out, f)
		}
	}
	return out
}

// indexed reports whether an index can find rows by these columns. One that starts with any of them
// is enough: the others only narrow it further. Failing that, partial names one for some of the rows.
func indexed(t *model.Table, columns []string, partial *string) bool {
	among := func(k model.IndexKey) bool { return slices.Contains(columns, k.Column) }
	for _, ix := range t.Indexes {
		starts := ix.Keys[:1]
		switch ix.Method {
		case "gin":
			starts = ix.Keys // Every column of these can be looked up on its own.
		case "brin":
			continue // Too coarse to find single rows, unless the table is sorted by them.
		}
		if !slices.ContainsFunc(starts, among) {
			continue
		}
		if ix.Where == "" || holdsForAny(ix.Where, columns) {
			return true
		}
		if *partial == "" {
			*partial = ix.Name
		}
	}
	return false
}

// holdsForAny reports whether looking a value up already makes the condition true, which is so when
// all it asks is that these columns are not null.
func holdsForAny(where string, columns []string) bool {
	for part := range strings.SplitSeq(where, " AND ") {
		column, ok := strings.CutSuffix(strings.Trim(part, "()"), " IS NOT NULL")
		if !ok || !slices.Contains(columns, strings.Trim(column, `"`)) {
			return false
		}
	}
	return true
}

// redundantIndexes finds indexes whose work another one on the same table can do.
func redundantIndexes(t *model.Table) []model.Finding {
	var out []model.Finding
	for i := range t.Indexes {
		if by := replacement(t, &t.Indexes[i]); by != nil {
			out = append(out, model.Finding{Kind: model.RedundantIndex, Table: t.ID, Index: t.Indexes[i].Name, CoveredBy: by.Name})
		}
	}
	return out
}

// replacement is the narrowest index that makes this one unnecessary and is not unnecessary itself.
func replacement(t *model.Table, ix *model.Index) *model.Index {
	var best *model.Index
	for _, other := range replacing(t, ix) {
		if len(replacing(t, other)) == 0 && (best == nil || len(other.Keys) < len(best.Keys)) {
			best = other
		}
	}
	return best
}

func replacing(t *model.Table, ix *model.Index) []*model.Index {
	if ix.Pinned {
		return nil
	}
	var out []*model.Index
	for i := range t.Indexes {
		other := &t.Indexes[i]
		// Of two that are the same, one has to stay.
		if other.Name != ix.Name && covers(other, ix) && !(covers(ix, other) && !other.Pinned && cmp.Less(ix.Name, other.Name)) {
			out = append(out, other)
		}
	}
	return out
}

// covers reports whether a can do everything b does. Only for B-trees, where an index on (a, b) is
// also one on (a).
func covers(a, b *model.Index) bool {
	if a.Method != "btree" || b.Method != "btree" || a.Where != b.Where || len(a.Keys) < len(b.Keys) {
		return false
	}
	// A unique index also keeps duplicates out, which only the same rule on the same columns does.
	if b.Rule != "" && (a.Rule != b.Rule || len(a.Keys) != len(b.Keys)) {
		return false
	}
	for i, k := range b.Keys {
		if a.Keys[i].Exact != k.Exact {
			return false
		}
	}
	for _, c := range b.Included {
		if !slices.Contains(a.Included, c) && !slices.ContainsFunc(a.Keys, func(k model.IndexKey) bool { return k.Column == c }) {
			return false
		}
	}
	return true
}
