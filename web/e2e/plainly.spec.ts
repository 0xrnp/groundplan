import { expect, test } from "@playwright/test";
import { plainly, unschemed } from "../src/plainly";

for (const [sql, plain] of [
  ["(status = 'open'::text)", "(status = 'open')"],
  [`'PENDING'::public."OrderStatus"`, "'PENDING'"],
  [`'PENDING'::"OrderStatus" AND x`, "'PENDING' AND x"],
  ["(kind)::text = 'Billing::Invoice'::text", "(kind) = 'Billing::Invoice'"],
  ["'it''s  public.x::y'::character varying(20)", "'it''s  public.x::y'"],
  ["now()::timestamp(3) without time zone > x", "now() > x"],
  ["'{}'::character varying[] OR (n)::double precision < 1", "'{}' OR (n) < 1"],
  ["numeric(10,2) not null default (0)::numeric(10,2)", "numeric(10,2) not null default (0)"],
  ["timestamp(6) without time zone", "timestamp(6) without time zone"],
  ["app_public.users and public.users", "app_public.users and users"],
] as const) {
  test(`plainly: ${sql}`, () => expect(plainly(sql)).toBe(plain));
}

test("only the usual schema is left out", () => {
  expect(unschemed("points to app_public.users (id)")).toBe("points to app_public.users (id)");
  expect(unschemed("points to public.users (id)")).toBe("points to users (id)");
});
