package findings

import (
	"slices"
	"strings"
	"testing"

	"github.com/0xrnp/groundplan/internal/model"
)

// index reads "name: a, b" and options after it: unique, pinned, gist, where <condition>, include <column>.
func index(line string) model.Index {
	head, options, _ := strings.Cut(line, " | ")
	name, keys, _ := strings.Cut(head, ": ")
	ix := model.Index{Name: name, Method: "btree"}
	for key := range strings.SplitSeq(keys, ", ") {
		column, _, _ := strings.Cut(key, " ") // "a desc" is column a; "lower(a)" is no column.
		if strings.Contains(column, "(") {
			column = ""
		}
		ix.Keys = append(ix.Keys, model.IndexKey{Column: column, Exact: key})
		ix.Columns = append(ix.Columns, column)
	}
	if slices.Contains(ix.Columns, "") {
		ix.Columns = nil
	}
	for option := range strings.SplitSeq(options, " | ") {
		word, rest, _ := strings.Cut(option, " ")
		switch word {
		case "unique":
			ix.Unique, ix.Rule = true, option
		case "pinned":
			ix.Pinned = true
		case "gist", "gin", "brin":
			ix.Method = word
		case "where":
			ix.Partial, ix.Where = true, rest
		case "include":
			ix.Included = append(ix.Included, rest)
		}
	}
	return ix
}

func orders(indexes ...string) model.Table {
	t := model.Table{ID: "public.orders", Name: "orders", Kind: model.KindTable, PrimaryKey: []string{"id"},
		Columns: []model.Column{{Name: "id"}, {Name: "code"}, {Name: "shop"}, {Name: "note", Nullable: true}}}
	for _, line := range indexes {
		t.Indexes = append(t.Indexes, index(line))
	}
	return t
}

func TestRedundantIndexes(t *testing.T) {
	for name, c := range map[string]struct {
		indexes []string
		want    string
	}{
		"the start of a wider one":            {[]string{"a: x", "ab: x, y"}, "a by ab"},
		"not the end of a wider one":          {[]string{"b: y", "ab: x, y"}, ""},
		"of two the same, one stays":          {[]string{"one: x", "two: x"}, "two by one"},
		"the primary key does its work":       {[]string{"pkey: id | unique | pinned", "ids: id"}, "ids by pkey"},
		"the primary key stays":               {[]string{"pkey: id | unique | pinned", "wide: id, x"}, ""},
		"the same rule twice":                 {[]string{"pkey: id | unique | pinned", "again: id | unique"}, "again by pkey"},
		"a rule is more than an index":        {[]string{"rule: x | unique", "wide: x, y"}, ""},
		"a rule on more columns is weaker":    {[]string{"rule: x | unique", "wide: x, y | unique"}, ""},
		"a different rule":                    {[]string{"rule: x | unique", "other: x | unique deferrable"}, ""},
		"another direction":                   {[]string{"down: x desc", "wide: x, y"}, ""},
		"another operator class":              {[]string{"text: x text_pattern_ops", "wide: x, y"}, ""},
		"an expression that starts another":   {[]string{"low: lower(x)", "wide: lower(x), y"}, "low by wide"},
		"only some rows":                      {[]string{"all: x", "some: x, y | where z"}, ""},
		"a smaller one for some rows":         {[]string{"some: x | where z", "all: x, y"}, ""},
		"the same rows":                       {[]string{"some: x | where z", "wide: x, y | where z"}, "some by wide"},
		"carries a column the other lacks":    {[]string{"more: x | include z", "wide: x, y"}, ""},
		"carries a column the other orders":   {[]string{"more: x | include y", "wide: x, y"}, "more by wide"},
		"only B-trees nest":                   {[]string{"g: x | gin", "wide: x, y | gin"}, ""},
		"points to one that stays, the least": {[]string{"a: x", "ab: x, y", "abc: x, y, z"}, "a by abc; ab by abc"},
	} {
		t.Run(name, func(t *testing.T) {
			table := orders(c.indexes...)
			var got []string
			for _, f := range redundantIndexes(&table) {
				got = append(got, f.Index+" by "+f.CoveredBy)
			}
			if strings.Join(got, "; ") != c.want {
				t.Errorf("got %q, want %q", strings.Join(got, "; "), c.want)
			}
		})
	}
}

func TestUnindexedKeys(t *testing.T) {
	for name, c := range map[string]struct {
		columns string
		indexes []string
		want    string // "missing", with the index for some rows if there is one.
	}{
		"none":                             {"note", nil, "missing"},
		"one":                              {"note", []string{"a: note"}, ""},
		"first of several":                 {"note", []string{"a: note, code"}, ""},
		"not first":                        {"note", []string{"a: code, note"}, "missing"},
		"on an expression":                 {"note", []string{"a: lower(note)"}, "missing"},
		"all rows that have one":           {"note", []string{"a: note | where note IS NOT NULL"}, ""},
		"other rows":                       {"note", []string{"a: note | where code IS NOT NULL"}, "missing a"},
		"fewer rows":                       {"note", []string{"a: note | where note IS NOT NULL AND (code > 5)"}, "missing a"},
		"some rows, and all":               {"note", []string{"a: note | where code > 5", "b: note"}, ""},
		"any column of a key with several": {"shop note", []string{"a: note"}, ""},
		"an exclusion constraint's":        {"shop", []string{"a: shop, during | gist"}, ""},
		"any column of a GIN index":        {"shop", []string{"a: tags, shop | gin"}, ""},
		"block ranges":                     {"shop", []string{"a: shop | brin"}, "missing"},
	} {
		t.Run(name, func(t *testing.T) {
			table := orders(c.indexes...)
			key := model.Relation{From: table.ID, FromColumns: strings.Fields(c.columns), To: "public.notes", Certainty: model.Declared}
			guess := model.Relation{From: table.ID, FromColumns: []string{"code"}, To: "public.codes", Certainty: model.Likely}
			got := ""
			// The same key twice is one finding, and a guess is none.
			for _, f := range unindexedKeys(&table, []model.Relation{key, key, guess}) {
				got += strings.TrimSpace("missing " + f.Index)
			}
			if got != c.want {
				t.Errorf("got %q, want %q", got, c.want)
			}
		})
	}
}

func TestNoPrimaryKey(t *testing.T) {
	keyed, bare := orders(), orders("wide: code, shop | unique", "narrow: code | unique", "loose: note | unique", "some: shop | unique | where z")
	bare.ID, bare.PrimaryKey = "public.bare", nil
	view := model.Table{ID: "public.view", Kind: model.KindView}
	split := model.Table{ID: "public.split", Kind: model.KindTable, Partitioned: true, PartitionsIndexed: true}
	got := Of(&model.Schema{Tables: []model.Table{keyed, bare, view, split}})
	if len(got) != 1 || got[0].Table != "public.bare" || got[0].Index != "narrow" || !slices.Equal(got[0].Columns, []string{"code"}) {
		t.Errorf("got %+v, want only bare, which narrow could identify", got)
	}
}
