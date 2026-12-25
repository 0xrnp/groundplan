// Package introspect reads a database's structure from the Postgres catalog.
// It never reads a row of the user's tables.
package introspect

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/0xrnp/groundplan/internal/model"
)

// Result is one consistent snapshot of the catalog.
type Result struct {
	Schema model.Schema
	Stats  model.Stats
	// Queries holds normalised SQL from pg_stat_statements when it was asked for.
	// It is only used to find joins, and is never written out.
	Queries []string
	// OwnQueriesOnly says that Postgres hid what other users ran.
	OwnQueriesOnly bool
	// Others names the other databases of the server that this user may connect to.
	Others []string
}

type Options struct {
	Database     string // Instead of the one the connection string names.
	QueryHistory bool
}

// userObjects leaves out Postgres's own schemas and anything an extension installed.
const userObjects = `
	n.nspname not in ('pg_catalog', 'information_schema')
	and n.nspname not like 'pg\_toast%' and n.nspname not like 'pg\_temp%'
	and not c.relispartition
	and not exists (
		select 1 from pg_depend d
		where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')`

func Read(ctx context.Context, dsn string, opts Options) (*Result, error) {
	// An unescaped / ? or # in a password ends the host early, and the rest of the password would
	// then show up in error messages as a port or a database name.
	if u, err := url.Parse(dsn); err == nil && u.Scheme != "" && u.User == nil && strings.Contains(dsn, "@") {
		return nil, errors.New("the user and password could not be read; write / ? # and @ in a password as %2F %3F %23 and %40")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		// pgx's message can repeat the connection string, password included.
		return nil, errors.New("the connection string is not valid; expected postgres://user:password@host:5432/database")
	}
	if opts.Database != "" {
		cfg.Database = opts.Database
	}
	if cfg.ConnectTimeout == 0 {
		cfg.ConnectTimeout = 10 * time.Second
	}
	cfg.RuntimeParams["application_name"] = "groundplan"
	// PgBouncer shares connections between clients, so nothing may outlive the transaction: no
	// named prepared statements, and the settings below are set inside it.
	cfg.DefaultQueryExecMode = pgx.QueryExecModeCacheDescribe

	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("could not connect to %s:%d/%s: %w", cfg.Host, cfg.Port, cfg.Database, err)
	}
	defer conn.Close(context.WithoutCancel(ctx))

	tx, err := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, fmt.Errorf("start a read-only transaction: %w", err)
	}
	defer tx.Rollback(context.WithoutCancel(ctx)) //nolint:errcheck // Nothing was written.

	for _, set := range []string{
		"set local search_path = pg_catalog",
		"set local statement_timeout = '60s'",
		"set local jit = off", // Compiling these queries takes longer than running them.
	} {
		if _, err := tx.Exec(ctx, set); err != nil {
			return nil, fmt.Errorf("prepare the transaction: %w", err)
		}
	}

	r := &reader{tx: tx, byOID: map[uint32]int{}}
	r.out.Schema.Version = model.Version
	r.out.Stats.Tables = map[string]model.TableStat{}
	for _, step := range []struct {
		what string
		run  func(context.Context) error
	}{
		{"server details", r.server},
		{"tables", r.tables},
		{"columns", r.columns},
		{"constraints", r.constraints},
		{"indexes", r.indexes},
		{"triggers", r.triggers},
		{"view dependencies", r.viewSources},
		{"enums", r.enums},
		{"other databases", r.others},
	} {
		if err := step.run(ctx); err != nil {
			return nil, fmt.Errorf("read %s: %w", step.what, err)
		}
	}
	if opts.QueryHistory {
		if err := r.queryHistory(ctx); err != nil {
			return nil, fmt.Errorf("read query history: %w", err)
		}
	}
	// Object IDs differ between copies of one database, so they must not decide the order.
	relations := r.out.Schema.Relations
	sort.Slice(relations, func(i, j int) bool { return relationKey(relations[i]) < relationKey(relations[j]) })
	for i := range r.out.Schema.Tables {
		sort.Strings(r.out.Schema.Tables[i].ReadsFrom)
	}
	return &r.out, nil
}

func relationKey(r model.Relation) string {
	return strings.Join([]string{r.From, strings.Join(r.FromColumns, ","), r.To, strings.Join(r.ToColumns, ",")}, "\x00")
}

type reader struct {
	tx    pgx.Tx
	out   Result
	byOID map[uint32]int // Index into out.Schema.Tables.
}

func (r *reader) table(oid uint32) *model.Table {
	i, ok := r.byOID[oid]
	if !ok {
		return nil
	}
	return &r.out.Schema.Tables[i]
}

// each runs a query and calls scan once per row.
func (r *reader) each(ctx context.Context, sql string, scan func(pgx.Rows) error) error {
	rows, err := r.tx.Query(ctx, sql)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if err := scan(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}

const oldestServer = 130000

func (r *reader) server(ctx context.Context) error {
	var number int
	if err := r.tx.QueryRow(ctx, `
		select current_setting('server_version'), current_setting('server_version_num')::int, current_database()::text`).
		Scan(&r.out.Stats.ServerVersion, &number, &r.out.Schema.Database); err != nil {
		return err
	}
	if number < oldestServer {
		return fmt.Errorf("this is Postgres %s, and groundplan needs 13 or newer", r.out.Stats.ServerVersion)
	}
	return nil
}

func (r *reader) tables(ctx context.Context) error {
	return r.each(ctx, `
		select c.oid, n.nspname, c.relname, c.relkind::text, c.relrowsecurity,
			coalesce(obj_description(c.oid, 'pg_class'), ''),
			case when c.relkind in ('v', 'm') then coalesce(pg_get_viewdef(c.oid, true), '') else '' end,
			case when c.relkind = 'p' then parts.rows else c.reltuples::bigint end,
			case when c.relkind = 'p' then parts.bytes
				when c.relkind in ('r', 'm') then coalesce(pg_total_relation_size(c.oid), 0) else 0 end,
			parts.n, parts.indexed
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		cross join lateral (
			select count(*)::int as n,
				coalesce(sum(greatest(leaf.reltuples, 0)), 0)::bigint as rows,
				coalesce(sum(pg_total_relation_size(leaf.oid)), 0)::bigint as bytes,
				coalesce(bool_or(exists (
					select 1 from pg_index i join pg_class ic on ic.oid = i.indexrelid
					where i.indrelid = leaf.oid and not ic.relispartition)), false) as indexed
			from pg_partition_tree(case when c.relkind = 'p' then c.oid end) p
			join pg_class leaf on leaf.oid = p.relid
			where p.isleaf and p.relid <> c.oid
		) parts
		where c.relkind in ('r', 'p', 'v', 'm', 'f') and `+userObjects+`
		order by n.nspname, c.relname`, func(rows pgx.Rows) error {
		var (
			oid  uint32
			kind string
			t    model.Table
			s    model.TableStat
		)
		if err := rows.Scan(&oid, &t.Schema, &t.Name, &kind, &t.RowSecurity, &t.Comment,
			&t.Definition, &s.Rows, &s.Bytes, &s.Partitions, &t.PartitionsIndexed); err != nil {
			return err
		}
		t.ID = t.Schema + "." + t.Name
		t.Partitioned = kind == "p"
		t.Kind = map[string]model.TableKind{
			"r": model.KindTable, "p": model.KindTable, "v": model.KindView,
			"m": model.KindMaterialized, "f": model.KindForeign}[kind]
		t.Definition = strings.TrimSpace(t.Definition)
		t.PrimaryKey, t.Columns = []string{}, []model.Column{}
		t.Indexes, t.Checks, t.Triggers = []model.Index{}, []model.Check{}, []model.Trigger{}
		r.byOID[oid] = len(r.out.Schema.Tables)
		r.out.Schema.Tables = append(r.out.Schema.Tables, t)
		r.out.Stats.Tables[t.ID] = s
		return nil
	})
}

func (r *reader) columns(ctx context.Context) error {
	return r.each(ctx, `
		select a.attrelid, a.attname, format_type(a.atttypid, a.atttypmod), not a.attnotnull,
			coalesce(pg_get_expr(d.adbin, d.adrelid), ''),
			a.attgenerated <> '' or a.attidentity <> '',
			case when ty.typtype = 'e' then format_type(ty.oid, null) else '' end,
			coalesce(col_description(a.attrelid, a.attnum), '')
		from pg_attribute a
		join pg_class c on c.oid = a.attrelid
		join pg_namespace n on n.oid = c.relnamespace
		join pg_type ty on ty.oid = a.atttypid
		left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
		where a.attnum > 0 and not a.attisdropped
			and c.relkind in ('r', 'p', 'v', 'm', 'f') and `+userObjects+`
		order by a.attrelid, a.attnum`, func(rows pgx.Rows) error {
		var (
			oid uint32
			c   model.Column
		)
		if err := rows.Scan(&oid, &c.Name, &c.Type, &c.Nullable, &c.Default, &c.Generated, &c.Enum, &c.Comment); err != nil {
			return err
		}
		if t := r.table(oid); t != nil {
			t.Columns = append(t.Columns, c)
		}
		return nil
	})
}

func (r *reader) constraints(ctx context.Context) error {
	return r.each(ctx, `
		select con.contype::text, con.conname, con.conrelid, con.confrelid,
			coalesce((select array_agg(a.attname::text order by k.ord)
				from unnest(con.conkey) with ordinality k(num, ord)
				join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.num), '{}'),
			coalesce((select array_agg(a.attname::text order by k.ord)
				from unnest(con.confkey) with ordinality k(num, ord)
				join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.num), '{}'),
			con.confdeltype::text, con.confupdtype::text, coalesce(pg_get_constraintdef(con.oid, true), '')
		from pg_constraint con
		where con.contype in ('p', 'f', 'c') and con.conrelid <> 0 and con.conparentid = 0
		order by con.conrelid, con.conname`, func(rows pgx.Rows) error {
		var (
			kind, name, onDelete, onUpdate, def string
			from, to                            uint32
			fromCols, toCols                    []string
		)
		if err := rows.Scan(&kind, &name, &from, &to, &fromCols, &toCols, &onDelete, &onUpdate, &def); err != nil {
			return err
		}
		t := r.table(from)
		if t == nil {
			return nil
		}
		switch kind {
		case "p":
			t.PrimaryKey = fromCols
		case "c":
			t.Checks = append(t.Checks, model.Check{Name: name, Definition: def})
		case "f":
			target := r.table(to)
			if target == nil {
				return nil
			}
			r.out.Schema.Relations = append(r.out.Schema.Relations, model.Relation{
				From: t.ID, FromColumns: fromCols, To: target.ID, ToColumns: toCols,
				Certainty: model.Declared, Name: name,
				OnDelete: map[string]string{
					"c": "deletes these rows too", "n": "clears the column",
					"d": "sets the default", "r": "is blocked", "a": "is blocked"}[onDelete],
				OnUpdate: map[string]string{
					"c": "updates these rows too", "n": "clears the column", "d": "sets the default"}[onUpdate],
			})
		}
		return nil
	})
}

func (r *reader) indexes(ctx context.Context) error {
	return r.each(ctx, `
		with pinned as materialized (
			select indexrelid from pg_index where indisprimary or indisexclusion or indisreplident or indisclustered
			-- By name in "on conflict on constraint", or by a foreign key that points here.
			union select conindid from pg_constraint where contype in ('u', 'f')
		)
		select i.indrelid, ic.relname, i.indisunique, coalesce(pg_get_indexdef(i.indexrelid), ''), am.amname,
			array(select coalesce(a.attname::text, '')
				from generate_series(1, i.indnkeyatts) k
				left join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[k - 1]
				order by k),
			array(select concat_ws(' ', pg_get_indexdef(i.indexrelid, k, true),
					i.indclass[k - 1], i.indcollation[k - 1], i.indoption[k - 1])
				from generate_series(1, i.indnkeyatts) k order by k),
			array(select a.attname::text
				from generate_series(i.indnkeyatts + 1, i.indnatts) k
				join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[k - 1]
				order by k),
			coalesce(pg_get_expr(i.indpred, i.indrelid, true), ''),
			-- The column for NULLS NOT DISTINCT is new in Postgres 15, so it is read by name.
			case when i.indisunique then concat_ws(' ', 'unique', case when not i.indimmediate then 'deferrable' end,
				case when (to_jsonb(i) ->> 'indnullsnotdistinct')::bool then 'nulls not distinct' end) else '' end,
			i.indexrelid in (select indexrelid from pinned)
				-- Dropping a partitioned table's index drops those of its partitions too.
				or (ic.relkind = 'I' and exists (select 1 from pg_partition_tree(i.indexrelid) p
					where p.relid in (select indexrelid from pinned)))
		from pg_index i
		join pg_class ic on ic.oid = i.indexrelid
		join pg_am am on am.oid = ic.relam
		where i.indisvalid
		order by i.indrelid, i.indisprimary desc, ic.relname`, func(rows pgx.Rows) error {
		var (
			oid          uint32
			ix           model.Index
			names, exact []string
		)
		if err := rows.Scan(&oid, &ix.Name, &ix.Unique, &ix.Definition, &ix.Method, &names, &exact,
			&ix.Included, &ix.Where, &ix.Rule, &ix.Pinned); err != nil {
			return err
		}
		t := r.table(oid)
		if t == nil {
			return nil
		}
		for i := range names {
			ix.Keys = append(ix.Keys, model.IndexKey{Column: names[i], Exact: exact[i]})
		}
		ix.Partial = ix.Where != ""
		ix.Columns = names
		if slices.Contains(names, "") {
			ix.Columns = []string{}
		}
		t.Indexes = append(t.Indexes, ix)
		return nil
	})
}

func (r *reader) triggers(ctx context.Context) error {
	return r.each(ctx, `
		select t.tgrelid, t.tgname, p.proname, coalesce(pg_get_triggerdef(t.oid, true), '')
		from pg_trigger t join pg_proc p on p.oid = t.tgfoid
		where not t.tgisinternal and t.tgparentid = 0
		order by t.tgrelid, t.tgname`, func(rows pgx.Rows) error {
		var (
			oid uint32
			tr  model.Trigger
		)
		if err := rows.Scan(&oid, &tr.Name, &tr.Function, &tr.Definition); err != nil {
			return err
		}
		tr.Definition = withoutArguments(tr.Definition)
		if t := r.table(oid); t != nil {
			t.Triggers = append(t.Triggers, tr)
		}
		return nil
	})
}

// withoutArguments hides what a trigger passes to its function. Webhooks keep API keys there, and these
// files get committed and shared.
func withoutArguments(definition string) string {
	const call = " EXECUTE FUNCTION "
	head, function, ok := strings.Cut(definition, call)
	name, arguments, _ := strings.Cut(function, "(")
	if !ok || arguments == ")" {
		return definition
	}
	return head + call + name + "(...)"
}

func (r *reader) viewSources(ctx context.Context) error {
	return r.each(ctx, `
		select distinct rw.ev_class, d.refobjid
		from pg_rewrite rw
		join pg_depend d on d.classid = 'pg_rewrite'::regclass and d.objid = rw.oid
			and d.refclassid = 'pg_class'::regclass and d.refobjid <> rw.ev_class
		join pg_class v on v.oid = rw.ev_class and v.relkind in ('v', 'm')
		order by 1, 2`, func(rows pgx.Rows) error {
		var view, source uint32
		if err := rows.Scan(&view, &source); err != nil {
			return err
		}
		if v, s := r.table(view), r.table(source); v != nil && s != nil {
			v.ReadsFrom = append(v.ReadsFrom, s.ID)
		}
		return nil
	})
}

func (r *reader) enums(ctx context.Context) error {
	r.out.Schema.Enums = []model.Enum{}
	return r.each(ctx, `
		select format_type(t.oid, null), array_agg(e.enumlabel::text order by e.enumsortorder)
		from pg_type t join pg_enum e on e.enumtypid = t.oid
		group by t.oid order by format_type(t.oid, null) collate "C"`, func(rows pgx.Rows) error {
		var e model.Enum
		if err := rows.Scan(&e.Name, &e.Values); err != nil {
			return err
		}
		r.out.Schema.Enums = append(r.out.Schema.Enums, e)
		return nil
	})
}

func (r *reader) others(ctx context.Context) error {
	return r.each(ctx, `
		select datname::text from pg_database
		where datallowconn and not datistemplate and datname not in (current_database(), 'postgres')
			and has_database_privilege(oid, 'connect')
		order by datname collate "C"`, func(rows pgx.Rows) error {
		var name string
		if err := rows.Scan(&name); err != nil {
			return err
		}
		r.out.Others = append(r.out.Others, name)
		return nil
	})
}

func (r *reader) queryHistory(ctx context.Context) error {
	var relation *string
	if err := r.tx.QueryRow(ctx, `
		select quote_ident(n.nspname) || '.pg_stat_statements'
		from pg_extension e join pg_namespace n on n.oid = e.extnamespace
		where e.extname = 'pg_stat_statements'`).Scan(&relation); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errors.New("the pg_stat_statements extension is not installed in this database")
		}
		return err
	}
	var all bool
	if err := r.tx.QueryRow(ctx, `select pg_has_role(current_user, 'pg_read_all_stats', 'usage')`).Scan(&all); err != nil {
		return err
	}
	r.out.OwnQueriesOnly = !all
	return r.each(ctx, `
		select query from `+*relation+`
		where dbid = (select oid from pg_database where datname = current_database())
			and query ~* '\mjoin\M|\mwhere\M'
		order by calls desc limit 5000`, func(rows pgx.Rows) error {
		var q string
		if err := rows.Scan(&q); err != nil {
			return err
		}
		r.out.Queries = append(r.out.Queries, q)
		return nil
	})
}
