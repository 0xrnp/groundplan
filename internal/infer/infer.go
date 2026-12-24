// Package infer finds relations between tables that no foreign key declares.
package infer

import (
	"fmt"
	"sort"
	"strings"

	"github.com/0xrnp/groundplan/internal/model"
	"github.com/0xrnp/groundplan/internal/words"
)

// How much each piece of evidence is worth. A relation is likely from 70 and possible from 45,
// so a matching name needs a matching type and an index, or a real join, to be called likely.
const (
	fullName    = 50 // customer_id and a table called customers
	partOfName  = 30 // billing_customer_id, or customer_id and shop_customers
	sameType    = 10
	indexed     = 15
	sameSchema  = 5
	joinedView  = 50
	joinedQuery = 50

	likelyFrom   = 70
	possibleFrom = 45
)

type candidate struct {
	from, column, to, target string
	score                    int
	evidence                 []string
}

type finder struct {
	schema *model.Schema
	tables map[string]*model.Table
	byKey  map[string][]*model.Table // Singular table name to tables.
	byEnd  map[string][]*model.Table // Any shorter ending of that name.
	byPK   map[string][]*model.Table // Single primary key column to tables, "id" excluded.
	byName map[string][]*model.Table
	known  map[string]bool // Columns a foreign key already covers.
	found  map[string]*candidate
}

// Relations returns the undeclared relations in s, most certain first. queries is optional SQL
// text to look for joins in.
func Relations(s *model.Schema, queries []string) []model.Relation {
	f := &finder{
		schema: s, tables: map[string]*model.Table{}, byKey: map[string][]*model.Table{},
		byEnd: map[string][]*model.Table{}, byPK: map[string][]*model.Table{},
		byName: map[string][]*model.Table{}, known: map[string]bool{}, found: map[string]*candidate{},
	}
	for i := range s.Tables {
		t := &s.Tables[i]
		f.tables[t.ID] = t
		f.byName[t.Name] = append(f.byName[t.Name], t)
		if t.IsView() {
			continue
		}
		parts := words.Split(t.Name)
		f.byKey[words.Key(parts)] = append(f.byKey[words.Key(parts)], t)
		for i := 1; i < len(parts); i++ {
			f.byEnd[words.Key(parts[i:])] = append(f.byEnd[words.Key(parts[i:])], t)
		}
		if len(t.PrimaryKey) == 1 && !generic[strings.ToLower(t.PrimaryKey[0])] {
			f.byPK[t.PrimaryKey[0]] = append(f.byPK[t.PrimaryKey[0]], t)
		}
	}
	for _, r := range s.Relations {
		for _, c := range r.FromColumns {
			f.known[r.From+"/"+c] = true
		}
	}

	for i := range s.Tables {
		if t := &s.Tables[i]; !t.IsView() {
			for _, c := range t.Columns {
				f.fromName(t, c)
			}
		}
	}
	for i := range s.Tables {
		if t := &s.Tables[i]; t.IsView() {
			f.fromSQL(t.Definition, joinedView, "the view "+t.Name+" joins on it")
		}
	}
	for _, q := range queries {
		f.fromSQL(q, joinedQuery, "queries that ran here join on it")
	}
	return f.relations()
}

var generic = map[string]bool{"id": true, "uuid": true, "guid": true, "key": true, "code": true, "name": true}

var keyWords = map[string]bool{"id": true, "uuid": true, "guid": true}

// fromName looks for the table a column such as customer_id is named after.
func (f *finder) fromName(t *model.Table, c model.Column) {
	if f.known[t.ID+"/"+c.Name] || c.Generated {
		return
	}
	parts := words.Split(c.Name)
	last := len(parts) - 1
	if last < 1 || !keyWords[parts[last]] {
		return
	}
	stem := parts[:last]
	if len(t.PrimaryKey) == 1 && t.PrimaryKey[0] == c.Name && words.Key(stem) == words.Key(words.Split(t.Name)) {
		return // orders.order_id is the table's own key, whatever other schema has an orders table too.
	}

	if to, target := f.pick(t, c, parts[last], f.byKey[words.Key(stem)]); to != nil {
		f.add(t, c, to, target, fullName, fmt.Sprintf("%s is named after %s", c.Name, to.Name))
		return
	}
	// shop_customers for customer_id.
	if to, target := f.pick(t, c, parts[last], f.byEnd[words.Key(stem)]); to != nil {
		f.add(t, c, to, target, partOfName, fmt.Sprintf("%s is close to the name %s", c.Name, to.Name))
		return
	}
	// billing_customer_id for customers: drop leading words until a table fits.
	for i := 1; i < len(stem); i++ {
		if to, target := f.pick(t, c, parts[last], f.byKey[words.Key(stem[i:])]); to != nil {
			f.add(t, c, to, target, partOfName, fmt.Sprintf("%s ends like the name %s", c.Name, to.Name))
			return
		}
	}
	// Last, a table whose own key has this name. It comes last because such a key is often
	// borrowed: a scan_id key on scan_reports still means scans.
	if own := others(f.byPK[c.Name], t); len(own) == 1 && typesFit(c.Type, own[0].Column(c.Name).Type) &&
		!(len(t.PrimaryKey) == 1 && t.PrimaryKey[0] == c.Name) {
		f.add(t, c, own[0], c.Name, partOfName, fmt.Sprintf("%s's key is also called %s", own[0].Name, c.Name))
	}
}

func others(ts []*model.Table, not *model.Table) []*model.Table {
	var out []*model.Table
	for _, t := range ts {
		if t != not {
			out = append(out, t)
		}
	}
	return out
}

// pick chooses the one table that fits, preferring the column's own schema. Two equally good
// tables give no answer: a wrong line on the map is worse than a missing one.
func (f *finder) pick(t *model.Table, c model.Column, keyWord string, options []*model.Table) (*model.Table, string) {
	type fit struct {
		table  *model.Table
		column string
	}
	var same, all []fit
	for _, o := range options {
		column := ""
		if o.Column(keyWord) != nil && o.UniqueOn(keyWord) {
			column = keyWord
		} else if len(o.PrimaryKey) == 1 {
			column = o.PrimaryKey[0]
		}
		if column == "" || o == t && column == c.Name || !typesFit(c.Type, o.Column(column).Type) {
			continue
		}
		all = append(all, fit{o, column})
		if o.Schema == t.Schema {
			same = append(same, fit{o, column})
		}
	}
	if len(same) == 1 {
		return same[0].table, same[0].column
	}
	if len(same) == 0 && len(all) == 1 {
		return all[0].table, all[0].column
	}
	return nil, ""
}

func typesFit(a, b string) bool { return family(a) == family(b) }

func family(t string) string {
	t, _, _ = strings.Cut(t, "(")
	switch t {
	case "smallint", "integer", "bigint", "numeric":
		return "number"
	case "text", "character varying", "character":
		return "text"
	}
	return t
}

func (f *finder) add(t *model.Table, c model.Column, to *model.Table, target string, score int, why string) {
	if stem, ok := strings.CutSuffix(strings.ToLower(c.Name), "id"); ok && len(stem) > 0 {
		for _, other := range t.Columns {
			if strings.ToLower(other.Name) == stem+"type" {
				return // subject_id with subject_type points to a different table per row.
			}
		}
	}
	key := t.ID + "/" + c.Name + ">" + to.ID + "/" + target
	cand := f.found[key]
	if cand == nil {
		cand = &candidate{from: t.ID, column: c.Name, to: to.ID, target: target}
		if to.Column(target).Type == c.Type {
			cand.score += sameType
			cand.evidence = append(cand.evidence, "both are "+c.Type)
		}
		for _, ix := range t.Indexes {
			if len(ix.Columns) > 0 && ix.Columns[0] == c.Name {
				cand.score += indexed
				cand.evidence = append(cand.evidence, "it is indexed")
				break
			}
		}
		if t.Schema == to.Schema {
			cand.score += sameSchema
		}
		f.found[key] = cand
	}
	for _, e := range cand.evidence {
		if e == why {
			return
		}
	}
	cand.score += score
	cand.evidence = append([]string{why}, cand.evidence...)
}

func (f *finder) fromSQL(sql string, score int, why string) {
	resolve := func(schema, name string) string {
		if schema != "" {
			if f.tables[schema+"."+name] != nil {
				return schema + "." + name
			}
			return ""
		}
		if ts := f.byName[name]; len(ts) == 1 {
			return ts[0].ID
		}
		if f.tables["public."+name] != nil {
			return "public." + name
		}
		return ""
	}
	for _, j := range joins(sql, resolve) {
		left, right := f.tables[j.leftTable], f.tables[j.rightTable]
		if left.IsView() || right.IsView() {
			continue
		}
		lc, rc := left.Column(j.leftColumn), right.Column(j.rightColumn)
		if lc == nil || rc == nil || !typesFit(lc.Type, rc.Type) {
			continue
		}
		// The side that identifies one row is the one being pointed to.
		leftOne, rightOne := left.UniqueOn(lc.Name), right.UniqueOn(rc.Name)
		switch {
		case rightOne && !leftOne && !f.known[left.ID+"/"+lc.Name]:
			f.add(left, *lc, right, rc.Name, score, why)
		case leftOne && !rightOne && !f.known[right.ID+"/"+rc.Name]:
			f.add(right, *rc, left, lc.Name, score, why)
		}
	}
}

func (f *finder) relations() []model.Relation {
	// Keep the best target of each column.
	best := map[string]*candidate{}
	for _, c := range f.found {
		k := c.from + "/" + c.column
		if b := best[k]; c.score >= possibleFrom && (b == nil || c.score > b.score || c.score == b.score && c.to+"/"+c.target < b.to+"/"+b.target) {
			best[k] = c
		}
	}
	out := []model.Relation{}
	for _, c := range best {
		certainty := model.Possible
		if c.score >= likelyFrom {
			certainty = model.Likely
		}
		out = append(out, model.Relation{
			From: c.from, FromColumns: []string{c.column}, To: c.to, ToColumns: []string{c.target},
			Certainty: certainty, Evidence: c.evidence,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Certainty != b.Certainty {
			return a.Certainty == model.Likely
		}
		if a.From != b.From {
			return a.From < b.From
		}
		return a.FromColumns[0] < b.FromColumns[0]
	})
	return out
}
