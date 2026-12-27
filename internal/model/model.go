// Package model describes a database's structure as groundplan reads, writes and shows it.
package model

import "sort"

// Version is the format of schema.json. Raise it when a reader of the old format would break.
const Version = 1

type Schema struct {
	Version   int        `json:"version"`
	Database  string     `json:"database"`
	Databases []string   `json:"databases,omitempty"` // When the map covers several.
	Areas     []Area     `json:"areas"`
	StartHere []Start    `json:"startHere"`
	Tables    []Table    `json:"tables"`
	Relations []Relation `json:"relations"`
	Enums     []Enum     `json:"enums"`
	Findings  []Finding  `json:"findings"`
	NoGuesses bool       `json:"noGuesses,omitempty"` // Guessing was turned off, so an absent link proves nothing.
	CanSave   bool       `json:"canSave,omitempty"`   // This page can write answers to the team's file.
}

// Area is a group of tables that belong together.
type Area struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Tables   []string `json:"tables"`             // Most connected first.
	Database string   `json:"database,omitempty"` // On a map of several.
	Note     string   `json:"note,omitempty"`     // What the team wrote about it.
}

// Start is one step of the suggested reading order.
type Start struct {
	Table  string `json:"table"`
	Reason string `json:"reason"`
}

type TableKind string

const (
	KindTable        TableKind = "table"
	KindView         TableKind = "view"
	KindMaterialized TableKind = "materialized view"
	KindForeign      TableKind = "foreign table"
)

type Table struct {
	ID          string    `json:"id"` // schema.name
	Schema      string    `json:"schema"`
	Name        string    `json:"name"`
	Kind        TableKind `json:"kind"`
	Comment     string    `json:"comment,omitempty"`
	Area        string    `json:"area"`
	Database    string    `json:"database,omitempty"` // On a map of several.
	Partitioned bool      `json:"partitioned,omitempty"`
	RowSecurity bool      `json:"rowSecurity,omitempty"`
	Definition  string    `json:"definition,omitempty"` // Views only.
	PrimaryKey  []string  `json:"primaryKey"`
	Columns     []Column  `json:"columns"`
	Indexes     []Index   `json:"indexes"`
	Checks      []Check   `json:"checks"`
	Triggers    []Trigger `json:"triggers"`
	ReadsFrom   []string  `json:"readsFrom,omitempty"` // Views only.

	// Some partitions have indexes of their own, which Indexes does not show.
	PartitionsIndexed bool `json:"-"`
}

func (t *Table) IsView() bool { return t.Kind == KindView || t.Kind == KindMaterialized }

func (t *Table) Column(name string) *Column {
	for i := range t.Columns {
		if t.Columns[i].Name == name {
			return &t.Columns[i]
		}
	}
	return nil
}

// UniqueOn reports whether exactly these columns identify one row.
func (t *Table) UniqueOn(columns ...string) bool {
	if sameSet(t.PrimaryKey, columns) {
		return true
	}
	for _, ix := range t.Indexes {
		if ix.Unique && !ix.Partial && sameSet(ix.Columns, columns) {
			return true
		}
	}
	return false
}

func sameSet(a, b []string) bool {
	if len(a) != len(b) || len(a) == 0 {
		return false
	}
	x, y := append([]string(nil), a...), append([]string(nil), b...)
	sort.Strings(x)
	sort.Strings(y)
	for i := range x {
		if x[i] != y[i] {
			return false
		}
	}
	return true
}

type Column struct {
	Name      string `json:"name"`
	Type      string `json:"type"`
	Nullable  bool   `json:"nullable"`
	Default   string `json:"default,omitempty"`
	Generated bool   `json:"generated,omitempty"`
	Enum      string `json:"enum,omitempty"`
	Comment   string `json:"comment,omitempty"`
}

type Index struct {
	Name       string   `json:"name"`
	Columns    []string `json:"columns"` // Empty when any key is an expression.
	Unique     bool     `json:"unique,omitempty"`
	Partial    bool     `json:"partial,omitempty"`
	Definition string   `json:"definition"`

	// Definition says the rest to people. These say it to code that compares indexes.
	Method   string     `json:"-"`
	Keys     []IndexKey `json:"-"`
	Included []string   `json:"-"` // Columns it carries along without ordering by them.
	Where    string     `json:"-"` // The condition of a partial index.
	Rule     string     `json:"-"` // What a unique index enforces; equal rules allow the same rows.
	Pinned   bool       `json:"-"` // The primary key, or something else in the database relies on it.
}

type IndexKey struct {
	Column string // Empty for an expression.
	Exact  string // Its text with operator class, collation and direction; equal keys sort alike.
}

type Check struct {
	Name       string `json:"name"`
	Definition string `json:"definition"`
}

type Trigger struct {
	Name       string `json:"name"`
	Function   string `json:"function"`
	Definition string `json:"definition"`
}

type Enum struct {
	Name   string   `json:"name"`
	Values []string `json:"values"`
}

type Certainty string

const (
	Declared  Certainty = "declared"  // A foreign key says so.
	Confirmed Certainty = "confirmed" // Someone on the team says so, in groundplan.json.
	Likely    Certainty = "likely"
	Possible  Certainty = "possible"
)

// Relation says that rows of From point to a row of To.
type Relation struct {
	From        string    `json:"from"`
	FromColumns []string  `json:"fromColumns"`
	To          string    `json:"to"`
	ToColumns   []string  `json:"toColumns"`
	Certainty   Certainty `json:"certainty"`
	Evidence    []string  `json:"evidence,omitempty"` // Why, for a relation no foreign key declares.
	OneToOne    bool      `json:"oneToOne,omitempty"`
	Name        string    `json:"name,omitempty"`     // The foreign key's own name.
	OnDelete    string    `json:"onDelete,omitempty"` // What deleting the row of To does.
	OnUpdate    string    `json:"onUpdate,omitempty"` // The same for changing its key, unless that is blocked.
}

type FindingKind string

const (
	NoPrimaryKey   FindingKind = "no-primary-key"
	UnindexedKey   FindingKind = "unindexed-foreign-key"
	RedundantIndex FindingKind = "redundant-index"
)

// Finding is something about a table that is worth a second look. It is not always a mistake.
type Finding struct {
	Kind  FindingKind `json:"kind"`
	Table string      `json:"table"`
	// The foreign key's columns, or those of the unique index that could be the primary key.
	Columns []string `json:"columns,omitempty"`
	To      string   `json:"to,omitempty"` // The table the foreign key points to.
	// The redundant index, the one that covers only some rows of a foreign key, or the unique one
	// that could be the primary key.
	Index     string `json:"index,omitempty"`
	CoveredBy string `json:"coveredBy,omitempty"` // The index that can do the redundant one's work.
}

// Change is what one day's builds found different in the structure.
type Change struct {
	Date  string `json:"date"` // 2006-01-02
	Edits []Edit `json:"edits"`
}

// Edit is one thing that is new, gone or different. It has no Was when it is new, and no Now when it
// is gone.
type Edit struct {
	Of   string `json:"of"`             // The table, view or enum.
	Part string `json:"part,omitempty"` // What in it, such as a column; nothing for the whole of it.
	Name string `json:"name,omitempty"`
	Was  string `json:"was,omitempty"`
	Now  string `json:"now,omitempty"`
}

// Stats holds what changes on its own as the database is used. It is kept out of
// Schema so that schema.json only changes in Git when the structure does.
type Stats struct {
	ServerVersion string               `json:"serverVersion"`
	Tables        map[string]TableStat `json:"tables"`
}

type TableStat struct {
	Rows       int64 `json:"rows"` // Postgres's estimate; -1 when it has none yet.
	Bytes      int64 `json:"bytes"`
	Partitions int   `json:"partitions,omitempty"`
}
