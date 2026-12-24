// Package model describes a database's structure as groundplan reads, writes and shows it.
package model

import "sort"

// Version is the format of schema.json. Raise it when a reader of the old format would break.
const Version = 1

type Schema struct {
	Version   int        `json:"version"`
	Database  string     `json:"database"`
	Areas     []Area     `json:"areas"`
	StartHere []Start    `json:"startHere"`
	Tables    []Table    `json:"tables"`
	Relations []Relation `json:"relations"`
	Enums     []Enum     `json:"enums"`
}

// Area is a group of tables that belong together.
type Area struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Tables []string `json:"tables"` // Most connected first.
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
	Partitioned bool      `json:"partitioned,omitempty"`
	RowSecurity bool      `json:"rowSecurity,omitempty"`
	Definition  string    `json:"definition,omitempty"` // Views only.
	PrimaryKey  []string  `json:"primaryKey"`
	Columns     []Column  `json:"columns"`
	Indexes     []Index   `json:"indexes"`
	Checks      []Check   `json:"checks"`
	Triggers    []Trigger `json:"triggers"`
	ReadsFrom   []string  `json:"readsFrom,omitempty"` // Views only.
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
	Declared Certainty = "declared" // A foreign key says so.
	Likely   Certainty = "likely"
	Possible Certainty = "possible"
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
