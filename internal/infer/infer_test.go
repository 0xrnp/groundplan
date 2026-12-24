package infer

import (
	"reflect"
	"testing"

	"github.com/0xrnp/groundplan/internal/model"
)

func table(name string, columns ...string) model.Table {
	t := model.Table{ID: "public." + name, Schema: "public", Name: name, Kind: model.KindTable, PrimaryKey: []string{"id"}}
	for _, c := range append([]string{"id"}, columns...) {
		t.Columns = append(t.Columns, model.Column{Name: c, Type: "bigint"})
	}
	return t
}

func find(t *testing.T, rs []model.Relation, from, column string) *model.Relation {
	t.Helper()
	for i := range rs {
		if rs[i].From == "public."+from && rs[i].FromColumns[0] == column {
			return &rs[i]
		}
	}
	return nil
}

func TestRelationsFromNames(t *testing.T) {
	orders := table("orders", "customer_id", "billing_address_id", "subject_id", "subject_type", "warehouse_id", "region_id")
	orders.Indexes = []model.Index{{Columns: []string{"customer_id"}}}
	regions := table("regions")
	regions.Columns[0].Type = "uuid"
	s := &model.Schema{Tables: []model.Table{
		orders, regions, table("customers"), table("addresses"), table("subjects"),
		table("eu_warehouses"), table("us_warehouses"),
	}}
	got := Relations(s, nil)

	if r := find(t, got, "orders", "customer_id"); r == nil || r.To != "public.customers" || r.Certainty != model.Likely {
		t.Errorf("customer_id: got %+v, want likely customers", r)
	}
	if r := find(t, got, "orders", "billing_address_id"); r == nil || r.To != "public.addresses" || r.Certainty != model.Possible {
		t.Errorf("billing_address_id: got %+v, want possible addresses", r)
	}
	for column, why := range map[string]string{
		"subject_id":   "it has a subject_type, so it points to several tables",
		"warehouse_id": "two tables fit equally well",
		"region_id":    "the types differ",
	} {
		if r := find(t, got, "orders", column); r != nil {
			t.Errorf("%s: got %+v, want nothing because %s", column, r, why)
		}
	}
}

func TestATableDoesNotPointToItsNamesake(t *testing.T) {
	s := &model.Schema{}
	for _, schema := range []string{"public", "archive"} {
		s.Tables = append(s.Tables, model.Table{
			ID: schema + ".orders", Schema: schema, Name: "orders", Kind: model.KindTable,
			PrimaryKey: []string{"order_id"}, Columns: []model.Column{{Name: "order_id", Type: "integer"}},
		})
	}
	if got := Relations(s, nil); len(got) != 0 {
		t.Errorf("got %+v, want nothing", got)
	}
}

func TestEqualCandidatesAlwaysGiveTheSameAnswer(t *testing.T) {
	customers := table("customers", "external_id")
	customers.Indexes = []model.Index{{Columns: []string{"external_id"}, Unique: true}}
	s := &model.Schema{Tables: []model.Table{table("orders", "customer_id"), customers}}
	query := []string{"select 1 from orders o join customers c on c.external_id = o.customer_id"}
	want := Relations(s, query)
	for range 50 {
		if got := Relations(s, query); !reflect.DeepEqual(got, want) {
			t.Fatalf("got %+v, then %+v", want, got)
		}
	}
}

func TestDeclaredRelationsAreNotRepeated(t *testing.T) {
	s := &model.Schema{
		Tables:    []model.Table{table("orders", "customer_id"), table("customers")},
		Relations: []model.Relation{{From: "public.orders", FromColumns: []string{"customer_id"}, To: "public.customers"}},
	}
	if got := Relations(s, nil); len(got) != 0 {
		t.Errorf("got %+v, want nothing", got)
	}
}

func TestRelationsFromQueries(t *testing.T) {
	s := &model.Schema{Tables: []model.Table{table("posts", "author"), table("users")}}
	if got := Relations(s, nil); len(got) != 0 {
		t.Fatalf("without queries: got %+v, want nothing", got)
	}
	got := Relations(s, []string{`SELECT * FROM posts p JOIN users u ON u.id = p.author WHERE p.id = $1`})
	if r := find(t, got, "posts", "author"); r == nil || r.To != "public.users" {
		t.Errorf("got %+v, want posts.author to users", got)
	}
}

func TestAJoinDoesNotSettleWhereAPolymorphicColumnPoints(t *testing.T) {
	s := &model.Schema{Tables: []model.Table{table("payments", "payable_id", "payable_type"), table("invoices")}}
	got := Relations(s, []string{`select 1 from payments p join invoices i on i.id = p.payable_id`})
	if len(got) != 0 {
		t.Errorf("got %+v, want nothing", got)
	}
}

func TestJoins(t *testing.T) {
	resolve := func(schema, name string) string {
		if name == "cte" {
			return ""
		}
		return name
	}
	for name, tc := range map[string]struct {
		sql  string
		want []join
	}{
		"aliases":       {`select 1 from orders o join customers as c on o.customer_id = c.id`, []join{{"orders", "customer_id", "customers", "id"}}},
		"comma list":    {`select 1 from orders o, customers c where c.id = o.customer_id`, []join{{"customers", "id", "orders", "customer_id"}}},
		"view brackets": {`FROM ((a JOIN b ON ((a.b_id = b.id))) JOIN c ON ((b.c_id = c.id)))`, []join{{"a", "b_id", "b", "id"}, {"b", "c_id", "c", "id"}}},
		"quoted":        {`select 1 from "Orders" "O" join users u on "O"."userId" = u.id`, []join{{"Orders", "userId", "users", "id"}}},
		"literals":      {`select 'from x join y on x.a = y.b' from a where a.id = $1 -- a.id = b.id`, nil},
		"reused alias":  {`select 1 from a x join b y on x.i = y.i where exists (select 1 from c x where x.i = y.i)`, nil},
		"cte":           {`select 1 from cte join a on cte.id = a.id`, nil},
	} {
		if got := joins(tc.sql, resolve); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: got %v, want %v", name, got, tc.want)
		}
	}
}
