package infer

import (
	"fmt"
	"strings"

	"github.com/0xrnp/groundplan/internal/model"
	"github.com/0xrnp/groundplan/internal/words"
)

// Across finds columns named after a table in another database of a joined schema. No foreign key can
// say so, whatever the tables look like. Columns that already lead somewhere are left alone, and so
// are names that fit tables of several databases, such as the jobs table every service has.
func Across(s *model.Schema) []model.Relation {
	look := &model.Schema{Relations: s.Relations}
	database := map[string]string{}
	for _, t := range s.Tables {
		database[t.ID] = t.Database
		if !t.IsView() {
			t.Schema = t.Database + "/" + t.Schema // Two databases can both have a catalogue schema.
			look.Tables = append(look.Tables, t)
		}
	}
	var out []model.Relation
	found := map[string]bool{}
	for _, r := range append(Relations(look, nil), byOtherKey(look)...) {
		from := r.From + "/" + r.FromColumns[0]
		if database[r.From] != database[r.To] && !found[from] && !unclear(look, r, database) {
			found[from] = true
			out = append(out, r)
		}
	}
	return out
}

// unclear reports whether a link's column could just as well mean a table at home, or a table that several
// other databases have. Within one database a near miss like that is only a weaker guess.
func unclear(s *model.Schema, r model.Relation, database map[string]string) bool {
	parts := words.Split(r.FromColumns[0])
	// legacy_job_id: what matters is the longest ending that names a table.
	for i := 0; i < len(parts)-1; i++ {
		stem := words.Key(parts[i : len(parts)-1])
		homes := map[string]bool{}
		for _, t := range s.Tables {
			name := words.Split(t.Name)
			exact := words.Key(name) == stem
			for j := 1; j < len(name) && database[t.ID] == database[r.From] && !exact; j++ {
				exact = words.Key(name[j:]) == stem // billing_customers for customer_id.
			}
			if exact {
				homes[database[t.ID]] = true
			}
		}
		if len(homes) > 0 {
			return homes[database[r.From]] || len(homes) > 1
		}
	}
	return false
}

// byOtherKey finds columns named after a table and one of its other keys, as customer_legacy_id is
// after customers.legacy_id. Systems that moved from another store keep such keys.
func byOtherKey(s *model.Schema) []model.Relation {
	byName := map[string][]*model.Table{}
	for i := range s.Tables {
		k := words.Key(words.Split(s.Tables[i].Name))
		byName[k] = append(byName[k], &s.Tables[i])
	}
	known := map[string]bool{}
	for _, r := range s.Relations {
		for _, c := range r.FromColumns {
			known[r.From+"/"+c] = true
		}
	}
	var out []model.Relation
	for i := range s.Tables {
		t := &s.Tables[i]
		for _, c := range t.Columns {
			parts := words.Split(c.Name)
			// The longest table name first: order_type_legacy_id is about order_types, not types.
			for n := len(parts) - 2; n > 0 && !known[t.ID+"/"+c.Name]; n-- {
				key := strings.Join(parts[n:], "_")
				var fits []*model.Table
				for _, o := range byName[words.Key(parts[:n])] {
					if o != t && o.Column(key) != nil && identifies(o, key) && typesFit(c.Type, o.Column(key).Type) {
						fits = append(fits, o)
					}
				}
				if len(fits) > 1 {
					break // It could be either, so say nothing.
				}
				if len(fits) == 1 {
					out = append(out, model.Relation{
						From: t.ID, FromColumns: []string{c.Name}, To: fits[0].ID, ToColumns: []string{key}, Certainty: model.Possible,
						Evidence: []string{fmt.Sprintf("%s is named after %s and its %s", c.Name, fits[0].Name, key), "both are " + c.Type},
					})
					break
				}
			}
		}
	}
	return out
}

// identifies reports whether a value of this column belongs to one row at most. An index on only the
// rows that have a value is enough for that.
func identifies(t *model.Table, column string) bool {
	if t.UniqueOn(column) {
		return true
	}
	for _, ix := range t.Indexes {
		if ix.Unique && len(ix.Columns) == 1 && ix.Columns[0] == column && ix.Where == column+" IS NOT NULL" {
			return true
		}
	}
	return false
}
