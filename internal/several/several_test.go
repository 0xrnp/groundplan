package several

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/0xrnp/groundplan/internal/changes"
	"github.com/0xrnp/groundplan/internal/model"
)

func one(database string) *model.Schema {
	return &model.Schema{
		Database:  database,
		Areas:     []model.Area{{ID: "orders", Name: "Orders", Tables: []string{"public.orders", "public.lines", "public.totals"}}},
		StartHere: []model.Start{{Table: "public.orders"}},
		Tables: []model.Table{
			{ID: "public.orders", Schema: "public", Name: "orders", Kind: model.KindTable, Area: "orders", PrimaryKey: []string{"id"},
				Columns: []model.Column{{Name: "id", Type: "bigint"}, {Name: "mood", Type: "public.mood", Enum: "public.mood"}}},
			{ID: "public.lines", Schema: "public", Name: "lines", Kind: model.KindTable, Area: "orders", Columns: []model.Column{{Name: "order_id", Type: "bigint"}}},
			{ID: "public.totals", Schema: "public", Name: "totals", Kind: model.KindView, Area: "orders", ReadsFrom: []string{"public.orders"}},
		},
		Relations: []model.Relation{{From: "public.lines", FromColumns: []string{"order_id"}, To: "public.orders", ToColumns: []string{"id"}, Certainty: model.Declared}},
		Enums:     []model.Enum{{Name: "public.mood", Values: []string{"good"}}},
		Findings:  []model.Finding{{Kind: model.UnindexedKey, Table: "public.lines", Columns: []string{"order_id"}, To: "public.orders"}},
	}
}

func stats() *model.Stats {
	return &model.Stats{ServerVersion: "18", Tables: map[string]model.TableStat{"public.orders": {Rows: 3}}}
}

func TestJoin(t *testing.T) {
	shop, billing := one("shop"), one("billing")
	all, sizes := Join([]*model.Schema{shop, billing}, []*model.Stats{stats(), stats()}, true)
	if !reflect.DeepEqual(shop, one("shop")) {
		t.Error("joining changed the schema it was given")
	}
	if all.Database != "shop, billing" || !reflect.DeepEqual(all.Databases, []string{"shop", "billing"}) {
		t.Errorf("the databases are %q and %v", all.Database, all.Databases)
	}
	if len(all.Tables) != 6 || len(all.Relations) != 2 || len(all.Areas) != 2 || len(sizes.Tables) != 2 {
		t.Fatalf("got %d tables, %d relations, %d areas and %d sizes", len(all.Tables), len(all.Relations), len(all.Areas), len(sizes.Tables))
	}
	// Whatever names a table, an area or an enum has to say which database it means.
	b, err := json.Marshal([]any{all, sizes})
	if err != nil {
		t.Fatal(err)
	}
	for _, bare := range []string{`"public.orders"`, `"public.lines"`, `"public.totals"`, `"orders":`, `"area":"orders"`, `"enum":"public.mood"`, `"name":"public.mood"`} {
		if strings.Contains(string(b), bare) {
			t.Errorf("%s is still there without its database", bare)
		}
	}
	if got := all.Tables[3]; got.ID != "billing/public.orders" || got.Area != "billing/orders" || got.Database != "billing" {
		t.Errorf("got table %s in area %s of %s", got.ID, got.Area, got.Database)
	}
}

func TestAreasOfAnEarlierMap(t *testing.T) {
	shop := one("shop")
	all, _ := Join([]*model.Schema{shop, one("billing")}, []*model.Stats{stats(), stats()}, true)
	all.Areas[1].Name = "Renamed"
	if got := Areas(shop, "shop", false); !reflect.DeepEqual(got, shop.Areas) {
		t.Errorf("from a map of shop alone: %+v", got)
	}
	want := []model.Area{{ID: "orders", Name: "Renamed", Tables: shop.Areas[0].Tables}}
	if got := Areas(all, "billing", true); !reflect.DeepEqual(got, want) {
		t.Errorf("from a map of both: %+v, want %+v", got, want)
	}
	if Areas(nil, "shop", true) != nil || Areas(shop, "billing", false) != nil || Areas(all, "support", true) != nil {
		t.Error("a database that was on no map has areas")
	}
	if got := Areas(shop, "shop_dev", true); !reflect.DeepEqual(got, shop.Areas) {
		t.Errorf("the only database lost its areas because it is called something else here: %+v", got)
	}
}

func join(names ...string) *model.Schema {
	var schemas []*model.Schema
	var sizes []*model.Stats
	for _, n := range names {
		schemas, sizes = append(schemas, one(n)), append(sizes, stats())
	}
	all, _ := Join(schemas, sizes, true)
	return all
}

// later is the database after a migration: a new column, and a key and an enum gone.
func later(database string) *model.Schema {
	s := one(database)
	s.Tables[1].Columns = append(s.Tables[1].Columns, model.Column{Name: "note", Type: "text"})
	s.Relations, s.Enums = nil, nil
	return s
}

func edited(before, after *model.Schema, past []model.Change) (string, []model.Change) {
	was, now, history := Comparable(before, after, past)
	var out []string
	for _, e := range changes.Between(was, now, false) {
		out = append(out, strings.TrimSpace(e.Of+" "+e.Name))
	}
	return strings.Join(out, ", "), history
}

func TestOnlyWhatIsOnBothMapsIsCompared(t *testing.T) {
	past := []model.Change{{Date: "2026-12-01", Edits: []model.Edit{{Of: "public.orders", Part: "column", Name: "fax", Was: "text"}}}}
	migrated := later("shop")
	migratedIn := func(name, other string) *model.Schema {
		all, _ := Join([]*model.Schema{later(name), one(other)}, []*model.Stats{stats(), stats()}, true)
		return all
	}
	both := migratedIn("shop", "billing")
	for _, c := range []struct {
		what          string
		before, after *model.Schema
		want          string
	}{
		{"one to the same", one("shop"), one("shop"), ""},
		{"one under another name", one("shop_dev"), migrated, "public.lines note, public.lines order_id, public.mood"},
		{"others added and gone", join("shop", "support"), both, "shop/public.lines note, shop/public.lines order_id, shop/public.mood"},
		{"one to several", one("shop"), both, "shop/public.lines note, shop/public.lines order_id, shop/public.mood"},
		{"several to one", join("billing", "shop"), migrated, "public.lines note, public.lines order_id, public.mood"},
		{"names with a slash", join("eu/shop", "eu"), migratedIn("eu/shop", "eu"), "eu/shop/public.lines note, eu/shop/public.lines order_id, eu/shop/public.mood"},
		{"nothing in common", one("support"), both, ""},
	} {
		if got, _ := edited(c.before, c.after, nil); got != c.want {
			t.Errorf("%s: got %q, want %q", c.what, got, c.want)
		}
	}
	// The history follows the tables, there and back.
	_, there := edited(one("shop"), both, past)
	if there[0].Edits[0].Of != "shop/public.orders" || past[0].Edits[0].Of != "public.orders" {
		t.Errorf("the history says %q, and what it was made from %q", there[0].Edits[0].Of, past[0].Edits[0].Of)
	}
	if _, back := edited(both, one("shop"), there); !reflect.DeepEqual(back, past) {
		t.Errorf("back on a map of its own, the history is %+v", back)
	}
}

func TestALinkOfOneRowIsKnownAsSuch(t *testing.T) {
	profiles := &model.Schema{Database: "people", Tables: []model.Table{{ID: "public.profiles", Schema: "public", Name: "profiles", Kind: model.KindTable,
		Columns: []model.Column{{Name: "order_id", Type: "bigint"}}, Indexes: []model.Index{{Columns: []string{"order_id"}, Unique: true}}}}}
	all, _ := Join([]*model.Schema{one("shop"), profiles}, []*model.Stats{stats(), stats()}, true)
	r := all.Relations[len(all.Relations)-1]
	if r.From != "people/public.profiles" || r.To != "shop/public.orders" || !r.OneToOne {
		t.Errorf("got %+v, want at most one profile for each order", r)
	}
}
