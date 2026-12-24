# groundplan

Understand a Postgres database you have never seen. groundplan draws it as a map: areas of tables that
belong together, down to every table, column and relation, including the relations no foreign key
declares.

This is an early prototype. "groundplan" is a working name.

## Try it

You need Go 1.27, Node and pnpm to build it, and a Postgres 13 or newer to look at.

```sh
make build
./groundplan open postgres://user:password@localhost:5432/shop
```

It opens a page that only your computer can reach. It reads the structure in a read-only transaction,
and never reads your rows. Set `DATABASE_URL` instead of passing the connection string to keep the
password out of your shell history.

Press `?` anywhere for an explanation of what you are looking at, or of the table or area under the
mouse, and `/` to search. Point at a column to see its link light up, drag a table to move it, and keep
zooming to go into an area or back out.

With a table open, press `p` to find the path to another one: the joins between them, what each means, the
SQL to copy, and a warning when a join would count rows more than once.

"Worth a look" in the sidebar lists what stands out in the structure: tables without a primary key, foreign
keys without an index, and indexes that another one covers. The largest tables come first. It stays quiet
when it cannot tell, and some of what it lists may be on purpose.

A database with several schemas can be shown by schema instead of by area, with the links between them.

## Share it with a team

```sh
./groundplan build -o docs/database
```

This writes a small website. Commit the folder, or host it anywhere that serves files, such as GitHub
Pages. Run it again after a migration: `data/schema.json` only changes when the structure does (or, with
`--query-history`, the queries), so the Git diff shows what the migration did. `data/stats.json` holds
row counts and sizes, which change on their own; leave it out of Git if you do not want that noise.

Each build also compares the database with the map it replaces, and adds what is different to
`data/changes.json`: tables, columns, keys, indexes, checks, triggers, views and enums. "What changed" in the
sidebar tells it day by day, and each table's page has its own part. Keep the folder between builds, or there
is nothing to compare with. A renamed table or column shows as one gone and one new.

When two branches conflict in the folder, take the main branch's version of it and build again.

Tables stay in the area they were in, and new ones join the area they are linked to most. To rename an
area, change its `name` under `areas` in `data/schema.json`; the next build keeps it. `--regroup` works
the areas out afresh.

The website shows your table and column names, so host it where only the right people can open it.

## Relations without a foreign key

A dashed amber line is a relation groundplan worked out, and the table's page says why:

- the column's name and type match another table's key, and whether it is indexed
- a view joins on it
- with `--query-history`, queries recorded by `pg_stat_statements` join on it

To see how far to trust them, a test hides every foreign key of a real database and counts how many come
back. "Right" compares with the real key, where the column has one:

| Schema | Tables | Keys found again | Likely ones right | Possible ones right |
| --- | --- | --- | --- | --- |
| GitLab | 1,140 | 78% | 99.6% | 91% |
| Lago | 184 | 96% | 100% | 100% |
| Pagila | 15 | 100% | 100% | 100% |

These schemas name their columns well. Expect less from one that does not.

## Working on it

```sh
make check   # Go tests, formatting and types
make e2e     # browser tests in Chromium and WebKit, with made-up databases
```

Before the first `make e2e`, run `cd web && pnpm exec playwright install chromium webkit`. `make test` with
`GROUNDPLAN_TEST_DSNS` set to one or more connection strings also measures the table above, and compares
the foreign keys listed as having no index with what Postgres's own planner says (Postgres 16 or newer).
With `GROUNDPLAN_TEST_SERVER` set to one whose user may create databases, a test makes a small awkward
database there, checks the whole list for it, and drops it again.

## Not here yet

AI explanations, notes, a guided tour, a CI job that comments on pull requests, and databases other
than Postgres.
