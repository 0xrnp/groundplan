package changes

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/0xrnp/groundplan/internal/model"
)

// shop is a small schema; each test changes its own copy.
func shop() *model.Schema {
	return &model.Schema{
		Tables: []model.Table{
			{ID: "public.orders", Kind: model.KindTable, PrimaryKey: []string{"id"},
				Columns: []model.Column{{Name: "id", Type: "uuid"}, {Name: "status", Type: "text", Nullable: true}, {Name: "customer_id", Type: "uuid"}},
				Indexes: []model.Index{
					{Name: "orders_pkey", Columns: []string{"id"}, Unique: true, Definition: "CREATE UNIQUE INDEX orders_pkey ON public.orders USING btree (id)"},
					{Name: "orders_status", Columns: []string{"status"}, Definition: "CREATE INDEX orders_status ON public.orders USING btree (status)"},
				}},
			{ID: "public.customers", Kind: model.KindTable, PrimaryKey: []string{"id"}, Columns: []model.Column{{Name: "id", Type: "uuid"}}},
			{ID: "public.totals", Kind: model.KindView, Definition: "select 1", Columns: []model.Column{{Name: "n", Type: "integer", Nullable: true}}},
		},
		Relations: []model.Relation{{From: "public.orders", FromColumns: []string{"customer_id"}, To: "public.customers", ToColumns: []string{"id"}, Certainty: model.Declared, OnDelete: "is blocked"}},
		Enums:     []model.Enum{{Name: "public.mood", Values: []string{"good", "bad"}}},
	}
}

func text(edits []model.Edit) string {
	var out []string
	for _, e := range edits {
		out = append(out, strings.TrimSpace(fmt.Sprintf("%s %s", strings.TrimPrefix(e.Of, "public."), strings.TrimSpace(e.Part+" "+e.Name)))+": "+e.Was+" > "+e.Now)
	}
	return strings.Join(out, "\n")
}

var digest = regexp.MustCompile(`\b[0-9a-f]{12}\b`)

func TestBetween(t *testing.T) {
	for name, c := range map[string]struct {
		change func(*model.Schema)
		want   string
	}{
		"nothing": {func(s *model.Schema) {}, ""},
		"another order, an area, a guess, a comment": {func(s *model.Schema) {
			slices.Reverse(s.Tables)
			s.Tables[0].Area, s.Tables[0].Comment = "elsewhere", "about it"
			s.Relations = append(s.Relations, model.Relation{From: "public.orders", FromColumns: []string{"status"}, To: "public.customers", Certainty: model.Likely})
		}, ""},
		"columns": {func(s *model.Schema) {
			c := s.Tables[0].Columns
			c[1].Type, c[1].Nullable, c[1].Default = "varchar(9)", false, "'new'"
			s.Tables[0].Columns = append(c[:2:2], model.Column{Name: "total", Type: "numeric", Nullable: true})
			s.Relations = nil
		}, "orders column customer_id: uuid not null > \norders column status: text > varchar(9) not null default 'new'\norders column total:  > numeric\n" +
			"orders foreign key customer_id: points to public.customers (id) > "},
		"a new table, without a line for each of its parts": {func(s *model.Schema) {
			s.Tables = append(s.Tables, model.Table{ID: "public.refunds", Kind: model.KindTable, PrimaryKey: []string{"id"}, Columns: []model.Column{{Name: "id"}}})
		}, "refunds:  > table"},
		"a table that is gone": {func(s *model.Schema) { s.Tables = s.Tables[1:]; s.Relations = nil }, "orders: table > "},
		"a table that became a view": {func(s *model.Schema) {
			s.Tables[1].Kind, s.Tables[1].PrimaryKey = model.KindView, nil
		}, "customers: table > view\ncustomers primary key: id > "},
		"indexes that look like the primary key's": {func(s *model.Schema) {
			s.Tables[0].Indexes = append(s.Tables[0].Indexes, model.Index{Name: "again", Columns: []string{"id"}, Unique: true, Definition: "CREATE UNIQUE INDEX again ON public.orders USING btree (id)"})
			s.Tables[2].Indexes = []model.Index{{Name: "low", Unique: true, Definition: "CREATE UNIQUE INDEX low ON public.totals USING btree (lower(n))"}}
		}, "orders index again:  > unique btree (id)\ntotals index low:  > unique btree (lower(n))"},
		"another column of the same table, a rule for changes, row security": {func(s *model.Schema) {
			s.Relations[0].ToColumns, s.Relations[0].OnUpdate = []string{"code"}, "updates these rows too"
			s.Tables[1].RowSecurity = true
		}, "customers row security:  > on\n" +
			"orders foreign key customer_id: points to public.customers (id) > points to public.customers (code), and changing its key updates these rows too"},
		"a rule, an index, a view and an enum": {func(s *model.Schema) {
			s.Relations[0].OnDelete = "deletes these rows too"
			s.Tables[0].Indexes[1].Definition = "CREATE INDEX orders_status ON public.orders USING btree (status, id)"
			s.Tables[2].Definition = "select 2"
			s.Enums[0].Values = []string{"good", "great"}
		}, "mood value bad: value > \nmood value great:  > value\n" +
			"orders foreign key customer_id: points to public.customers (id) > points to public.customers (id), and deleting that row deletes these rows too\n" +
			"orders index orders_status: btree (status) > btree (status, id)\ntotals query: digest > digest"},
	} {
		t.Run(name, func(t *testing.T) {
			after := shop()
			c.change(after)
			got := digest.ReplaceAllString(text(Between(shop(), after, false)), "digest")
			if got != c.want {
				t.Errorf("got\n%s\nwant\n%s", got, c.want)
			}
		})
	}
}

func TestBetweenVersionsOfPostgres(t *testing.T) {
	after := shop()
	after.Tables[2].Definition = "SELECT 1"
	after.Tables[2].Columns[0].Type = "bigint"
	if got := text(Between(shop(), after, true)); got != "totals column n: integer > bigint" {
		t.Errorf("got %s, want only the column", got)
	}
}

func TestAdd(t *testing.T) {
	edit := func(of, part, name, was, now string) model.Edit {
		return model.Edit{Of: of, Part: part, Name: name, Was: was, Now: now}
	}
	old := []model.Change{{Date: "2026-12-20", Edits: []model.Edit{edit("a", "column", "x", "", "text")}}}
	for name, c := range map[string]struct {
		first, second []model.Edit
		want          string
	}{
		"nothing new":              {nil, nil, ""},
		"twice the same day":       {[]model.Edit{edit("a", "column", "y", "", "text")}, []model.Edit{edit("a", "column", "z", "", "text")}, "a column y:  > text\na column z:  > text"},
		"tried and taken back":     {[]model.Edit{edit("a", "column", "y", "", "text")}, []model.Edit{edit("a", "column", "y", "text", "")}, ""},
		"changed twice":            {[]model.Edit{edit("a", "column", "y", "int", "text")}, []model.Edit{edit("a", "column", "y", "text", "uuid")}, "a column y: int > uuid"},
		"new, then improved":       {[]model.Edit{edit("b", "", "", "", "table")}, []model.Edit{edit("b", "column", "y", "", "text")}, "b:  > table"},
		"changed, then gone":       {[]model.Edit{edit("a", "column", "y", "int", "text")}, []model.Edit{edit("a", "", "", "table", "")}, "a: table > "},
		"dropped and made again":   {[]model.Edit{edit("a", "", "", "table", "")}, []model.Edit{edit("a", "", "", "", "table")}, "a: table > table"},
		"made and dropped":         {[]model.Edit{edit("b", "", "", "", "table")}, []model.Edit{edit("b", "", "", "table", "")}, ""},
		"nothing after a real day": {[]model.Edit{edit("a", "column", "y", "", "text")}, nil, "a column y:  > text"},
	} {
		t.Run(name, func(t *testing.T) {
			got := Add(Add(old, "2026-12-24", c.first), "2026-12-24", c.second)
			if n := len(got); n == 0 || got[n-1].Date != "2026-12-20" || len(got[n-1].Edits) != 1 {
				t.Fatalf("the earlier day changed: %+v", got)
			}
			today := ""
			if len(got) == 2 {
				today = text(got[0].Edits)
			}
			if today != c.want || (c.want == "") != (len(got) == 1) {
				t.Errorf("got %d days, %q, want %q", len(got), today, c.want)
			}
		})
	}
	behind := Add(Add(old, "2026-12-24", []model.Edit{edit("a", "column", "y", "", "text")}), "2026-12-23", []model.Edit{edit("a", "column", "z", "", "text")})
	if len(behind) != 2 || behind[0].Date != "2026-12-24" || len(behind[0].Edits) != 2 {
		t.Errorf("a clock that is behind: got %+v", behind)
	}
	long := old
	for i := range 150 {
		long = Add(long, fmt.Sprintf("2027-%03d", i), []model.Edit{edit("a", "column", "x", "", "text")})
	}
	if len(long) != kept || long[0].Date != "2027-149" {
		t.Errorf("kept %d days, the newest %s", len(long), long[0].Date)
	}
}

func TestAKeyDoesNotRepeatItsOwnDatabase(t *testing.T) {
	joined := func() *model.Schema {
		s := shop()
		for i := range s.Tables {
			s.Tables[i].ID, s.Tables[i].Database = "shop/"+s.Tables[i].ID, "shop"
		}
		s.Relations[0].From, s.Relations[0].To = "shop/"+s.Relations[0].From, "shop/"+s.Relations[0].To
		return s
	}
	before := joined()
	before.Relations = nil
	edits := Between(before, joined(), false)
	if len(edits) != 1 || edits[0].Of != "shop/public.orders" || edits[0].Now != "points to public.customers (id)" {
		t.Errorf("got %+v", edits)
	}
}
