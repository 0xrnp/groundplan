// Package changes works out what a migration did, by comparing two readings of a database, and keeps
// a short history of it.
package changes

import (
	"cmp"
	"crypto/sha256"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/0xrnp/groundplan/internal/model"
)

// kept is how many days with changes the history goes back. Git has the rest.
const kept = 100

// parts lists what is compared within a table or enum, in the order it is shown.
var parts = []string{"", "primary key", "column", "foreign key", "index", "check", "trigger", "row security", "query", "value"}

type key struct{ of, part, name string }

// Between lists what is different in the new schema. It leaves out what groundplan worked out itself,
// such as areas and guessed links, and comments. Another version of Postgres can print the same view
// differently, so after an upgrade the views' queries are not compared.
func Between(before, after *model.Schema, upgraded bool) []model.Edit {
	was, now := describe(before), describe(after)
	edits := map[key]model.Edit{}
	for k, text := range was {
		if now[k] != text {
			edits[k] = model.Edit{Of: k.of, Part: k.part, Name: k.name, Was: text, Now: now[k]}
		}
	}
	for k, text := range now {
		if _, ok := was[k]; !ok {
			edits[k] = model.Edit{Of: k.of, Part: k.part, Name: k.name, Now: text}
		}
	}
	if upgraded {
		maps.DeleteFunc(edits, func(k key, _ model.Edit) bool { return k.part == "query" })
	}
	return tidy(edits)
}

// Add puts edits at the top of the history. Those of one day become one entry, so what a migration
// tried and took back on the way does not stay. A computer whose clock or time zone is behind the one
// that built last adds to that one's day, which keeps the days in order.
func Add(history []model.Change, date string, edits []model.Edit) []model.Change {
	if len(history) > 0 && history[0].Date >= date {
		date = history[0].Date
		merged := map[key]model.Edit{}
		for _, e := range history[0].Edits {
			merged[key{e.Of, e.Part, e.Name}] = e
		}
		for _, e := range edits {
			k := key{e.Of, e.Part, e.Name}
			if first, ok := merged[k]; ok {
				e.Was = first.Was
			}
			merged[k] = e
			// A table dropped and made again stays, since its parts can be different now.
			if e.Was == e.Now && (e.Part != "" || e.Was == "") {
				delete(merged, k)
			}
		}
		edits, history = tidy(merged), history[1:]
	}
	out := []model.Change{}
	if len(edits) > 0 {
		out = append(out, model.Change{Date: date, Edits: edits})
	}
	out = append(out, history...)
	return out[:min(len(out), kept)]
}

// tidy sorts edits, and leaves out the parts of a table that is itself new or gone.
func tidy(edits map[key]model.Edit) []model.Edit {
	var out []model.Edit
	for k, e := range edits {
		if whole, ok := edits[key{of: k.of}]; k.part == "" || !ok || (whole.Was != "" && whole.Now != "") {
			out = append(out, e)
		}
	}
	slices.SortFunc(out, func(a, b model.Edit) int {
		return cmp.Or(cmp.Compare(a.Of, b.Of), cmp.Compare(slices.Index(parts, a.Part), slices.Index(parts, b.Part)), cmp.Compare(a.Name, b.Name))
	})
	return out
}

// describe says in words what each part of the schema is, so that equal text means nothing changed.
func describe(s *model.Schema) map[key]string {
	out := map[key]string{}
	for i := range s.Tables {
		t := &s.Tables[i]
		out[key{of: t.ID}] = string(t.Kind)
		if len(t.PrimaryKey) > 0 {
			out[key{t.ID, "primary key", ""}] = strings.Join(t.PrimaryKey, ", ")
		}
		for _, c := range t.Columns {
			out[key{t.ID, "column", c.Name}] = column(c)
		}
		for i, ix := range t.Indexes {
			if i == 0 && len(t.PrimaryKey) > 0 && ix.Unique && slices.Equal(ix.Columns, t.PrimaryKey) {
				continue // The primary key's own, which always comes first.
			}
			// "CREATE UNIQUE INDEX name ON table USING btree (a, b)": what comes after the names.
			_, on, _ := strings.Cut(ix.Definition, " USING ")
			if ix.Unique {
				on = "unique " + on
			}
			out[key{t.ID, "index", ix.Name}] = on
		}
		for _, c := range t.Checks {
			out[key{t.ID, "check", c.Name}] = c.Definition
		}
		for _, tr := range t.Triggers {
			out[key{t.ID, "trigger", tr.Name}] = tr.Definition
		}
		if t.RowSecurity {
			out[key{t.ID, "row security", ""}] = "on"
		}
		if t.Definition != "" {
			// Too long to keep twice; that it changed is what matters.
			out[key{t.ID, "query", ""}] = fmt.Sprintf("%x", sha256.Sum256([]byte(t.Definition)))[:12]
		}
	}
	database := map[string]string{}
	for i := range s.Tables {
		database[s.Tables[i].ID] = s.Tables[i].Database
	}
	for _, r := range s.Relations {
		if r.Certainty != model.Declared {
			continue
		}
		k := key{r.From, "foreign key", strings.Join(r.FromColumns, " + ")}
		text := "points to " + strings.TrimPrefix(r.To, database[r.From]+"/") + " (" + strings.Join(r.ToColumns, ", ") + ")"
		if r.OnDelete != "" && r.OnDelete != "is blocked" {
			text += ", and deleting that row " + r.OnDelete
		}
		if r.OnUpdate != "" {
			text += ", and changing its key " + r.OnUpdate
		}
		if other, ok := out[k]; ok { // One column can have several keys.
			text = other + "; " + text
		}
		out[k] = text
	}
	for _, e := range s.Enums {
		out[key{of: e.Name}] = "enum"
		for _, v := range e.Values {
			out[key{e.Name, "value", v}] = "value"
		}
	}
	return out
}

func column(c model.Column) string {
	text := c.Type
	if !c.Nullable {
		text += " not null"
	}
	switch {
	case c.Generated && c.Default != "":
		text += " generated as " + c.Default
	case c.Generated:
		text += " generated"
	case c.Default != "":
		text += " default " + c.Default
	}
	return text
}
