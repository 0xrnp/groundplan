package infer

import (
	"testing"

	"github.com/0xrnp/groundplan/internal/model"
)

// in puts tables in a database, as a joined schema has them.
func in(database string, tables ...model.Table) []model.Table {
	for i := range tables {
		tables[i].ID = database + "/" + tables[i].ID
		tables[i].Database = database
	}
	return tables
}

func TestAcross(t *testing.T) {
	customers := table("customers", "legacy_code", "nickname")
	customers.Indexes = []model.Index{{Columns: []string{"legacy_code"}, Unique: true, Where: "legacy_code IS NOT NULL"}}
	invoices := table("invoices", "customer_id", "customer_legacy_code", "customer_nickname", "job_id", "parent_id", "product_id", "vendor_id", "old_job_id")
	invoices.Columns[6].Type = "integer" // Fits billing_vendors at home a little less well.
	view := table("customer_totals", "customer_id")
	view.Kind = model.KindView
	s := &model.Schema{}
	s.Tables = append(s.Tables, in("shop", customers, table("jobs"), table("vendors"), table("products"), table("orders", "customer_id"))...)
	s.Tables = append(s.Tables, in("billing", invoices, table("products"), table("billing_vendors"), view)...)
	s.Tables = append(s.Tables, in("support", table("jobs"), table("export_jobs"))...)
	s.Relations = []model.Relation{{From: "billing/public.invoices", FromColumns: []string{"parent_id"}, To: "billing/public.invoices", ToColumns: []string{"id"}}}

	got := map[string]string{}
	for _, r := range Across(s) {
		if len(r.Evidence) == 0 || r.Certainty == model.Declared {
			t.Errorf("%s.%s is %s because of %v, want a guess with its reasons", r.From, r.FromColumns[0], r.Certainty, r.Evidence)
		}
		got[r.From+"."+r.FromColumns[0]] = r.To + "." + r.ToColumns[0]
	}
	want := map[string]string{
		"billing/public.invoices.customer_id":          "shop/public.customers.id",
		"billing/public.invoices.customer_legacy_code": "shop/public.customers.legacy_code",
	}
	for from, to := range want {
		if got[from] != to {
			t.Errorf("%s leads to %q, want %q", from, got[from], to)
		}
		delete(got, from)
	}
	// A nickname is not unique, two databases have jobs, products and vendors are at home, and a view is no table.
	if len(got) > 0 {
		t.Errorf("also got %v, want no more", got)
	}
}
