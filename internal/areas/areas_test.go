package areas

import (
	"reflect"
	"testing"

	"github.com/0xrnp/groundplan/internal/model"
)

func shop() *model.Schema {
	s := &model.Schema{}
	for _, n := range []string{
		"users", "orders", "order_items", "order_refunds", "order_notes",
		"invoices", "invoice_lines", "invoice_taxes", "audit",
	} {
		s.Tables = append(s.Tables, model.Table{ID: "public." + n, Schema: "public", Name: n, Kind: model.KindTable})
	}
	for _, r := range [][2]string{
		{"orders", "users"}, {"invoices", "users"}, {"order_items", "orders"}, {"order_refunds", "orders"},
		{"order_notes", "orders"}, {"invoice_lines", "invoices"}, {"invoice_taxes", "invoices"},
	} {
		s.Relations = append(s.Relations, model.Relation{From: "public." + r[0], To: "public." + r[1], Certainty: model.Declared})
	}
	return s
}

func TestAssign(t *testing.T) {
	s := shop()
	Assign(s, nil)

	area, total := map[string]string{}, 0
	for _, a := range s.Areas {
		total += len(a.Tables)
		for _, id := range a.Tables {
			area[id] = a.Name
		}
	}
	if total != len(s.Tables) {
		t.Errorf("areas hold %d tables, want each of the %d once", total, len(s.Tables))
	}
	if a := area["public.order_items"]; a != "Orders" || a != area["public.order_refunds"] {
		t.Errorf("order_items is in %q and order_refunds in %q, want both in Orders", a, area["public.order_refunds"])
	}
	if a := area["public.invoice_lines"]; a != "Invoices" {
		t.Errorf("invoice_lines is in %q, want Invoices", a)
	}
	if a := area["public.audit"]; a != otherName {
		t.Errorf("audit is in %q, want %q since nothing links to it", a, otherName)
	}
	if len(s.StartHere) == 0 || s.StartHere[0].Table != "public.orders" {
		t.Errorf("start here = %+v, want orders first", s.StartHere)
	}
}

func TestAssignIsRepeatable(t *testing.T) {
	want := shop()
	Assign(want, nil)
	for range 20 {
		got := shop()
		Assign(got, nil)
		if !reflect.DeepEqual(got, want) {
			t.Fatal("the same schema gave a different map")
		}
	}
}

func TestAssignEmpty(t *testing.T) {
	s := &model.Schema{}
	Assign(s, nil)
	if len(s.Areas) != 0 || s.StartHere == nil {
		t.Errorf("got %+v, want no areas and an empty reading order", s)
	}
}

func TestAssignKeepsThePreviousMap(t *testing.T) {
	old := shop()
	Assign(old, nil)
	old.Areas[0].Name = "Sales" // Someone renamed it in the committed file.
	was := map[string]string{}
	for _, tb := range old.Tables {
		was[tb.ID] = tb.Area
	}

	s := shop()
	s.Tables = append(s.Tables[1:], // users is gone; three tables are new.
		model.Table{ID: "public.parcels", Schema: "public", Name: "parcels", Kind: model.KindTable},
		model.Table{ID: "public.scans", Schema: "public", Name: "scans", Kind: model.KindTable},
		model.Table{ID: "public.zebra", Schema: "public", Name: "zebra", Kind: model.KindTable})
	s.Relations = append(s.Relations[2:],
		model.Relation{From: "public.scans", To: "public.parcels", Certainty: model.Declared},
		model.Relation{From: "public.parcels", To: "public.orders", Certainty: model.Declared})
	Assign(s, old.Areas)

	now := map[string]string{}
	for _, tb := range s.Tables {
		now[tb.ID] = tb.Area
		if before, ok := was[tb.ID]; ok && before != tb.Area {
			t.Errorf("%s moved from %s to %s", tb.ID, before, tb.Area)
		}
	}
	if now["public.parcels"] != was["public.orders"] || now["public.scans"] != was["public.orders"] {
		t.Errorf("parcels is in %q and scans in %q, want both beside orders in %q",
			now["public.parcels"], now["public.scans"], was["public.orders"])
	}
	if now["public.zebra"] != "other-tables" {
		t.Errorf("zebra is in %q, want other-tables since nothing links to it", now["public.zebra"])
	}
	if s.Areas[0].Name != "Sales" {
		t.Errorf("the first area is called %q, want the name someone gave it", s.Areas[0].Name)
	}
	for _, a := range s.Areas {
		for _, id := range a.Tables {
			if id == "public.users" {
				t.Error("users is still on the map after it was dropped")
			}
		}
	}
}

func TestNewTablesThatOnlyKnowEachOtherGetTheirOwnArea(t *testing.T) {
	s := shop()
	Assign(s, nil)
	previous := s.Areas
	previous[0].ID = "parcels" // A renamed area can hold the ID the new one would like.

	s = shop()
	for _, n := range []string{"parcels", "parcel_scans", "parcel_labels"} {
		s.Tables = append(s.Tables, model.Table{ID: "public." + n, Schema: "public", Name: n, Kind: model.KindTable})
	}
	Assign(s, previous)
	last := s.Areas[len(s.Areas)-1]
	if last.Name != "Parcels" || last.ID != "parcels-2" || len(last.Tables) != 3 {
		t.Errorf("got %+v, want the three parcel tables in an area of their own", last)
	}
}

func TestTitleKeepsLettersWhole(t *testing.T) {
	if got := title("équipes"); got != "Équipes" {
		t.Errorf("got %q, want Équipes", got)
	}
}

func TestViewsFollowTheTablesTheyRead(t *testing.T) {
	s := shop()
	view := func(name string, reads ...string) {
		v := model.Table{ID: "public." + name, Schema: "public", Name: name, Kind: model.KindView}
		for _, r := range reads {
			v.ReadsFrom = append(v.ReadsFrom, "public."+r)
		}
		s.Tables = append(s.Tables, v)
	}
	view("exports_orders", "order_items", "orders", "invoices")
	view("exports_invoices", "invoices", "orders")
	view("exports_invoice_lines", "invoice_lines")
	view("exports_of_exports", "exports_invoices")
	view("exports_nothing")
	Assign(s, nil)
	area := map[string]string{}
	for _, tb := range s.Tables {
		area[tb.Name] = tb.Area
	}
	for name, like := range map[string]string{
		"exports_orders": "orders", "exports_invoices": "invoices",
		"exports_invoice_lines": "invoices", "exports_of_exports": "invoices", "exports_nothing": "audit",
	} {
		if area[name] != area[like] {
			t.Errorf("%s is in %q, want it with %s in %q", name, area[name], like, area[like])
		}
	}
}

func TestTheOnlyAreaIsNotCalledOther(t *testing.T) {
	s := &model.Schema{Tables: []model.Table{{ID: "public.a", Schema: "public", Name: "a"}, {ID: "public.b", Schema: "public", Name: "b"}}}
	Assign(s, nil)
	if len(s.Areas) != 1 || s.Areas[0].Name != onlyName {
		t.Fatalf("got %+v, want one area called %q", s.Areas, onlyName)
	}
	// Once there are more, it is the rest again.
	more := shop()
	more.Tables = append(more.Tables, s.Tables...)
	Assign(more, s.Areas)
	for _, a := range more.Areas {
		if a.Name == onlyName {
			t.Errorf("one of %d areas is still called %q", len(more.Areas), onlyName)
		}
	}
	s.Areas[0].Name = "Mine"
	Assign(s, s.Areas)
	if s.Areas[0].Name != "Mine" {
		t.Errorf("the name someone chose became %q", s.Areas[0].Name)
	}
}
