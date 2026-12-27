// Package several puts databases of one server on one map, with the links between them.
package several

import (
	"slices"
	"strings"

	"github.com/0xrnp/groundplan/internal/infer"
	"github.com/0xrnp/groundplan/internal/model"
)

// Join returns one schema for all of them. Every ID starts with its database, as in core/site.locations,
// because two databases can both have a table called public.jobs. guess is whether to look for links between them.
func Join(schemas []*model.Schema, stats []*model.Stats, guess bool) (*model.Schema, *model.Stats) {
	all := &model.Schema{Version: model.Version, Areas: []model.Area{}, StartHere: []model.Start{}, Tables: []model.Table{},
		Relations: []model.Relation{}, Enums: []model.Enum{}, Findings: []model.Finding{}}
	sizes := &model.Stats{Tables: map[string]model.TableStat{}}
	for n, s := range schemas {
		in := func(id string) string { return s.Database + "/" + id }
		each := func(ids []string) []string {
			out := make([]string, len(ids))
			for i, id := range ids {
				out[i] = in(id)
			}
			return out
		}
		all.Databases = append(all.Databases, s.Database)
		for _, a := range s.Areas {
			a.ID, a.Database, a.Tables = in(a.ID), s.Database, each(a.Tables)
			all.Areas = append(all.Areas, a)
		}
		for _, t := range s.Tables {
			t.ID, t.Area, t.Database = in(t.ID), in(t.Area), s.Database
			if t.ReadsFrom != nil {
				t.ReadsFrom = each(t.ReadsFrom)
			}
			t.Columns = slices.Clone(t.Columns)
			for i := range t.Columns {
				if t.Columns[i].Enum != "" {
					t.Columns[i].Enum = in(t.Columns[i].Enum)
				}
			}
			all.Tables = append(all.Tables, t)
		}
		for _, r := range s.Relations {
			r.From, r.To = in(r.From), in(r.To)
			all.Relations = append(all.Relations, r)
		}
		for _, e := range s.StartHere {
			e.Table = in(e.Table)
			all.StartHere = append(all.StartHere, e)
		}
		for _, e := range s.Enums {
			e.Name = in(e.Name)
			all.Enums = append(all.Enums, e)
		}
		for _, f := range s.Findings {
			f.Table = in(f.Table)
			if f.To != "" {
				f.To = in(f.To)
			}
			all.Findings = append(all.Findings, f)
		}
		sizes.ServerVersion = stats[n].ServerVersion
		for id, st := range stats[n].Tables {
			sizes.Tables[in(id)] = st
		}
	}
	all.Database = strings.Join(all.Databases, ", ")
	if !guess {
		return all, sizes
	}
	table := map[string]*model.Table{}
	for i := range all.Tables {
		table[all.Tables[i].ID] = &all.Tables[i]
	}
	for _, r := range infer.Across(all) {
		r.OneToOne = table[r.From].UniqueOn(r.FromColumns...)
		all.Relations = append(all.Relations, r)
	}
	return all, sizes
}

// Areas returns the areas one database had on an earlier map, whether that was of it alone or of several.
// From one database alone to one alone its name does not matter: the same one is often called shop_dev
// on one computer and shop on another.
func Areas(before *model.Schema, database string, alone bool) []model.Area {
	if before == nil {
		return nil
	}
	if len(before.Databases) == 0 {
		if alone || before.Database == database {
			return before.Areas
		}
		return nil
	}
	var out []model.Area
	for _, a := range before.Areas {
		if a.Database != database {
			continue
		}
		own := model.Area{ID: strings.TrimPrefix(a.ID, database+"/"), Name: a.Name}
		for _, id := range a.Tables {
			own.Tables = append(own.Tables, strings.TrimPrefix(id, database+"/"))
		}
		out = append(out, own)
	}
	return out
}

// Comparable returns an earlier map, its history and the new map ready to compare: with IDs as the new
// one has them, and only the databases that are on both. Adding a database to a map is not a migration,
// so its tables must not show up as new.
func Comparable(before, after *model.Schema, past []model.Change) (*model.Schema, *model.Schema, []model.Change) {
	switch {
	case len(before.Databases) == 0 && len(after.Databases) == 0:
		return before, after, past
	case len(before.Databases) == 0:
		in := func(id string) string {
			if databaseOf(id, after.Databases) != "" {
				return id // Left from an earlier map of several.
			}
			return before.Database + "/" + id
		}
		only := []string{before.Database}
		return pick(before, before.Database, after.Databases, in), pick(after, "", only, same), rename(past, in)
	case len(after.Databases) == 0:
		out := func(id string) string {
			if databaseOf(id, before.Databases) == after.Database {
				return strings.TrimPrefix(id, after.Database+"/")
			}
			return id
		}
		if !slices.Contains(before.Databases, after.Database) {
			return &model.Schema{}, &model.Schema{}, past
		}
		return pick(before, "", []string{after.Database}, out), after, rename(past, out)
	}
	return pick(before, "", after.Databases, same), pick(after, "", before.Databases, same), past
}

func same(id string) string { return id }

// pick returns what a comparison looks at, for some of the databases on a map. database is the only one
// on a map that does not say.
func pick(s *model.Schema, database string, names []string, rename func(string) string) *model.Schema {
	out := &model.Schema{}
	home := map[string]string{}
	for _, t := range s.Tables {
		if t.Database == "" {
			t.Database = database
		}
		home[t.ID] = t.Database
		if slices.Contains(names, t.Database) {
			t.ID = rename(t.ID)
			t.Database = databaseOf(t.ID, names)
			out.Tables = append(out.Tables, t)
		}
	}
	for _, r := range s.Relations {
		if slices.Contains(names, home[r.From]) {
			r.From, r.To = rename(r.From), rename(r.To)
			out.Relations = append(out.Relations, r)
		}
	}
	for _, e := range s.Enums {
		from := database
		if from == "" {
			from = databaseOf(e.Name, s.Databases)
		}
		if slices.Contains(names, from) {
			e.Name = rename(e.Name)
			out.Enums = append(out.Enums, e)
		}
	}
	return out
}

// databaseOf returns which of these databases an ID starts with. A name can hold a slash too, so the
// longest one that fits is meant.
func databaseOf(id string, names []string) string {
	found := ""
	for _, name := range names {
		if len(name) > len(found) && strings.HasPrefix(id, name+"/") {
			found = name
		}
	}
	return found
}

func rename(past []model.Change, to func(string) string) []model.Change {
	out := slices.Clone(past)
	for i := range out {
		out[i].Edits = slices.Clone(out[i].Edits)
		for j := range out[i].Edits {
			out[i].Edits[j].Of = to(out[i].Edits[j].Of)
		}
	}
	return out
}
