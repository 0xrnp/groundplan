// Package notes applies what a team wrote down about its database: which links are right or wrong, and
// a few words about an area. It is kept in a file of its own, so that it can live in Git.
package notes

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"sort"
	"strings"

	"github.com/0xrnp/groundplan/internal/model"
)

// Notes is the content of groundplan.json.
type Notes struct {
	Links []Link            `json:"links"`
	Areas map[string]string `json:"areas"` // What to say about an area, by its name or ID.
	// Guesses is false for a team that wants none on its map. Left out, there are some.
	Guesses *bool `json:"guesses"`
}

// Link is an answer about one column: whether it points to the other one.
type Link struct {
	From     string `json:"from"` // Table IDs, as the map shows them.
	Column   string `json:"column"`
	To       string `json:"to"`
	ToColumn string `json:"toColumn"`
	Right    *bool  `json:"right"` // Required, so that a line with a typo is not read as "wrong".
}

// Read parses the file. A misspelled field is an error, or its answer would be lost without a word.
func Read(file []byte) (Notes, error) {
	var n Notes
	d := json.NewDecoder(bytes.NewReader(file))
	d.DisallowUnknownFields()
	if err := d.Decode(&n); err != nil {
		return Notes{}, err
	}
	if _, err := d.Token(); err != io.EOF {
		return Notes{}, errors.New("there is more after the closing brace")
	}
	if name := repeated(json.NewDecoder(bytes.NewReader(file)), false); name != "" {
		return Notes{}, fmt.Errorf("%q is there twice in the same place; put the two together", name)
	}
	answered := map[[4]string]bool{}
	target := map[[2]string]bool{} // Columns that a line already says are right.
	for i, l := range n.Links {
		if l.From == "" || l.Column == "" || l.To == "" || l.ToColumn == "" || l.Right == nil {
			return Notes{}, fmt.Errorf(`link %d needs "from", "column", "to", "toColumn" and "right"`, i+1)
		}
		k := [4]string{l.From, l.Column, l.To, l.ToColumn}
		if right, ok := answered[k]; ok && right != *l.Right {
			return Notes{}, fmt.Errorf("%s.%s is marked both right and wrong", l.From, l.Column)
		}
		if _, ok := answered[k]; !ok && *l.Right {
			column := [2]string{l.From, l.Column}
			if target[column] {
				return Notes{}, fmt.Errorf("%s.%s has two right targets; a column can point to one", l.From, l.Column)
			}
			target[column] = true
		}
		answered[k] = *l.Right
	}
	return n, nil
}

// repeated returns a name that one object has twice, as a merge in Git can leave behind. Only the last
// would count, and the next answer saved would take the other out of the file. d has valid JSON.
func repeated(d *json.Decoder, exact bool) string {
	t, _ := d.Token() //nolint:errcheck // It was read once already.
	if t != json.Delim('{') && t != json.Delim('[') {
		return ""
	}
	seen := map[string]bool{}
	for d.More() {
		areas := false
		if t == json.Delim('{') {
			k, _ := d.Token() //nolint:errcheck
			name, _ := k.(string)
			field := name
			if !exact {
				field = strings.ToLower(name) // "Links" is read as "links". Areas are names, not fields.
			}
			if seen[field] {
				return name
			}
			seen[field], areas = true, field == "areas"
		}
		if name := repeated(d, areas); name != "" {
			return name
		}
	}
	d.Token() //nolint:errcheck // The closing brace.
	return ""
}

// Answer puts an answer about one link in the file, in place of an earlier one about it. One with no
// Right takes the earlier one out. The rest of the file keeps its order, so that a Git diff is one line.
func (n Notes) Answer(l Link) (Notes, error) {
	links := slices.DeleteFunc(slices.Clone(n.Links), func(o Link) bool {
		return o.From == l.From && o.Column == l.Column && o.To == l.To && o.ToColumn == l.ToColumn
	})
	if l.Right != nil {
		// By name, not at the end, where two people's answers would conflict every time.
		at := slices.IndexFunc(links, func(o Link) bool { return o.key() > l.key() })
		if at < 0 {
			at = len(links)
		}
		links = slices.Insert(links, at, l)
	}
	n.Links = links
	// Reading it back holds an answer from the page to the same rules as one written by hand.
	return Read(n.File())
}

func (l Link) key() string { return strings.Join([]string{l.From, l.Column, l.To, l.ToColumn}, "\n") }

// File writes the notes with one link on each line.
func (n Notes) File() []byte {
	var parts []string
	if n.Guesses != nil {
		parts = append(parts, `  "guesses": `+line(*n.Guesses))
	}
	if len(n.Links) == 0 {
		parts = append(parts, `  "links": []`)
	} else {
		rows := make([]string, len(n.Links))
		for i, l := range n.Links {
			rows[i] = "    " + line(l)
		}
		parts = append(parts, "  \"links\": [\n"+strings.Join(rows, ",\n")+"\n  ]")
	}
	if len(n.Areas) > 0 {
		var rows []string
		for _, name := range slices.Sorted(maps.Keys(n.Areas)) {
			rows = append(rows, "    "+line(name)+": "+line(n.Areas[name]))
		}
		parts = append(parts, "  \"areas\": {\n"+strings.Join(rows, ",\n")+"\n  }")
	}
	return []byte("{\n" + strings.Join(parts, ",\n") + "\n}\n")
}

func line(v any) string {
	var b strings.Builder
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	e.Encode(v) //nolint:errcheck // Text and booleans always encode.
	return strings.TrimSpace(b.String())
}

// Apply marks the links of s that were confirmed, adds those groundplan did not find, and takes out the
// wrong ones. prefix is what a map of several databases puts before this schema's table IDs. Links whose
// tables or columns are not all in s are left for later, and applying twice changes nothing.
func (n Notes) Apply(s *model.Schema, prefix string) {
	tables := byID(s, prefix)
	for _, l := range n.Links {
		from, to := tables[l.From], tables[l.To]
		if from == nil || to == nil || from.Column(l.Column) == nil || to.Column(l.ToColumn) == nil {
			continue
		}
		same := func(r model.Relation) bool {
			return prefix+r.From == l.From && prefix+r.To == l.To &&
				slices.Equal(r.FromColumns, []string{l.Column}) && slices.Equal(r.ToColumns, []string{l.ToColumn})
		}
		if i := slices.IndexFunc(s.Relations, same); i >= 0 && s.Relations[i].Certainty == model.Declared {
			continue // A foreign key says so already, whatever the file says.
		}
		if !*l.Right {
			s.Relations = slices.DeleteFunc(s.Relations, same)
			continue
		}
		if keyed(s, prefix, l) {
			continue // The column already belongs to a foreign key, which wins over the file.
		}
		// A column with a confirmed target needs no other guess.
		s.Relations = slices.DeleteFunc(s.Relations, func(r model.Relation) bool {
			return (r.Certainty == model.Likely || r.Certainty == model.Possible) &&
				prefix+r.From == l.From && slices.Equal(r.FromColumns, []string{l.Column})
		})
		if slices.ContainsFunc(s.Relations, same) {
			continue
		}
		s.Relations = append(s.Relations, model.Relation{
			From: from.ID, FromColumns: []string{l.Column}, To: to.ID, ToColumns: []string{l.ToColumn},
			Certainty: model.Confirmed, OneToOne: from.UniqueOn(l.Column),
		})
	}
}

// keyed reports whether a foreign key already uses the link's column.
func keyed(s *model.Schema, prefix string, l Link) bool {
	return slices.ContainsFunc(s.Relations, func(r model.Relation) bool {
		return r.Certainty == model.Declared && prefix+r.From == l.From && slices.Contains(r.FromColumns, l.Column)
	})
}

// Finish applies the notes to the whole map, links between databases included, and returns what in the
// file no longer fits it, so that a rename does not silently drop an answer.
func (n Notes) Finish(s *model.Schema) []string {
	n.Apply(s, "")
	var stale []string
	tables := byID(s, "")
	for _, l := range n.Links {
		for _, end := range [][2]string{{l.From, l.Column}, {l.To, l.ToColumn}} {
			if t := tables[end[0]]; t == nil || t.Column(end[1]) == nil {
				stale = append(stale, "there is no column "+end[0]+"."+end[1])
			}
		}
		declared := slices.ContainsFunc(s.Relations, func(r model.Relation) bool {
			return r.Certainty == model.Declared && r.From == l.From && r.To == l.To &&
				slices.Equal(r.FromColumns, []string{l.Column}) && slices.Equal(r.ToColumns, []string{l.ToColumn})
		})
		switch {
		case declared && !*l.Right:
			stale = append(stale, l.From+"."+l.Column+" is marked wrong, but a foreign key declares it")
		case !declared && *l.Right && keyed(s, "", l):
			stale = append(stale, l.From+"."+l.Column+" already has a foreign key, which wins over the file")
		}
	}
	used := map[string]bool{}
	for i := range s.Areas {
		a := &s.Areas[i]
		a.Note = "" // An area kept from an earlier map brings its old one along.
		// On a map of several databases, areas are written as database/name.
		name := a.Name
		if a.Database != "" {
			name = a.Database + "/" + a.Name
		}
		for _, key := range []string{a.ID, name} {
			if note, ok := n.Areas[key]; ok {
				a.Note, used[key] = note, true
			}
		}
	}
	for key := range n.Areas {
		if !used[key] {
			stale = append(stale, "there is no area "+key)
		}
	}
	sort.Strings(stale)
	return slices.Compact(stale)
}

func byID(s *model.Schema, prefix string) map[string]*model.Table {
	tables := map[string]*model.Table{}
	for i := range s.Tables {
		tables[prefix+s.Tables[i].ID] = &s.Tables[i]
	}
	return tables
}
