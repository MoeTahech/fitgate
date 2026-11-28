# Plan: Admin guard flash (fix)

Branch: `fix/admin-guard-flash`, from `main` at `57f7c1b` (PR #6 merged).

Researched against the Next.js 16.4.6 docs in `node_modules/next/dist/docs/` (streaming
"The HTTP contract", `loading.js` "Status codes", `not-found`, `instant`, Proxy, "Authentication
with Cache Components") and the Better Auth 1.7.27 source (`get-session`, `nextCookies`).

## The bug

Signed in as a MEMBER or TRAINER, opening any admin page briefly shows the admin shell (sidebar,
page heading, skeletons) before the 404. `src/app/admin/layout.tsx` renders `AdminNav` with no
check. Every admin `page.tsx` renders its `<main>`, its `PageHeader` (list pages), and its skeleton
fallbacks outside the `<Suspense>` around its guarded data component. So all of that is part of
the prerendered static shell, and `requirePageUser(returnTo, "ADMIN")` runs only later, in the
streamed part. All seven admin pages are built this way: `/admin/members[/[userId]]`,
`/admin/memberships[/[id]]`, `/admin/payments`, and also `/admin/users` (`UsersTable`) and
`/admin/trainers` (`TrainerInvites`). No data leaks, because the data components, read models,
actions and services check the role.

The response status is `200`. No render-time fix can change that. The docs say that with Cache
Components "Next.js sends the prerendered shell and headers that preload CSS, fonts, and images
while the request-time check runs. This starts a `200` response even when the shell has no visible
UI or the route sets `instant = false`. A later `notFound()` still renders the not-found UI and
adds `noindex`." Only Proxy can return a request-time `404`.

## Decisions

| # | Decision |
|---|---|
| 1 | **The admin layout gates the whole admin area, inside its own `<Suspense>`.** `layout.tsx` renders `<Suspense fallback={<AdminAreaFallback />}><AdminArea>{children}</AdminArea></Suspense>` and nothing else. `AdminArea` (sibling file `admin-area.tsx`, an async server component) first awaits `requirePageUser(ADMIN_HOME, "ADMIN")`, and only then returns the current grid with `AdminNav` and `{children}`. For a MEMBER or TRAINER it throws `notFound()` before returning anything. |
| 2 | **Admin markup renders only inside the checked boundary.** React renders `{children}` only once `AdminArea` returns it. So everything an admin page renders (its `<main>`, page and section headings, descriptions, skeleton fallbacks, data components), and the sidebar, exists only after the check. Nothing admin-specific is in the prerendered shell; it is the root layout plus `AdminAreaFallback`. Pages need no change for this, and new admin pages get it from the layout. The layout test asserts it for every admin page. One exception the layout can't cover: each page's static `metadata` title ("Members · FitGate", …). Next resolves `metadata` outside the layout tree. Checked by hand (see Verification); if it reaches non-admins, I'll report it with options rather than fix it here. **Found after `npm run build`, both accepted as known gaps (decision 10 in `memberships-ui.md`):** the `<title>` is in each prerendered HTML shell; and each list page's prefetch segment (`__PAGE__.segment.rsc`) still holds its fixed `PageHeader`/`SectionHeader` text, because a page segment is prerendered apart from the layout's check. Neither holds data or is shown to a non-admin. Also seen in the browser check (dev only): a non-admin visit logs "Could not validate `instant` because the target segment was prevented from rendering", because the gate stops the page from rendering; accepted as noise. |
| 3 | **Why the gate is not a top-level `await` outside Suspense.** A session read outside `<Suspense>` is a blocking-route build error with Cache Components. `export const instant = false` would allow it, but the status would still be `200` (see "The bug"). It would also make every navigation into `/admin` wait on the server, and the "Authentication with Cache Components" guide advises against it ("Keep the session read out of a layout's top level"). With the gate inside the layout's own boundary: the build stays valid with no `instant` export; navigations into `/admin` show the fallback at once (partial prefetch); and navigations between admin pages keep the layout, so they behave as now. |
| 4 | **The fallback is neutral.** `AdminAreaFallback` is a plain container with one generic `Skeleton`: no sidebar shape, no `<main>`, no text, no links. Admins see it for the length of one session read on a full page load. Non-admins see it, then the not-found UI. |
| 5 | **Non-admins get the not-found UI with status `200` and `noindex`.** A real `404` status was considered and deferred. It would need Proxy to read the session from the database. That means an extra DB query on every admin request (page loads, client navigations, prefetches), which the Proxy docs advise against. It is also unverified that Better Auth runs inside Proxy (the `server-only` import, the Prisma adapter, the `nextCookies` plugin). And Proxy would no longer be a cookie-presence check only, while it must stay non-authoritative. `src/proxy.ts` does not change. |
| 6 | **The gate's sign-in return path is `ADMIN_HOME` (`/admin/members`, the first `ADMIN_NAV` item).** A layout gets no `searchParams` and no pathname. The normal signed-out case never reaches it: Proxy redirects requests without a session cookie and keeps the full path and query. The gate redirects only a cookie whose session is no longer valid (expired or revoked), and then to `/sign-in?next=/admin/members`. Before, that case kept the deep path through the page guard (`6a5a8d2`). `/admin` itself has no page, so it can't be the return path. |
| 7 | **Every existing guard layer stays.** In order: (0) Proxy, cookie-presence redirect, never an authorization decision; (1) the admin layout gate (new); (2) each data component's `requirePageUser(returnTo, "ADMIN")`; (3) each read model's `requireRole("ADMIN")`; (4) each action's `requireRole("ADMIN")`; (5) `requireActiveAdmin` inside each service transaction. |
| 8 | **Server components get a render helper for tests.** `react-dom/server` renders async server components. `renderToStaticMarkup` (our `renderMarkup`) doesn't wait: a pending async component shows its nearest `<Suspense>` fallback. So `renderMarkup(<AdminLayout>…)` is the pre-check shell. That was checked against React 19.3: an `<h1>` outside a boundary renders, and the boundary shows its fallback. A new `renderServerMarkup(element)` in `tests/support/markup.ts` uses `prerenderToNodeStream` from `react-dom/static`. It awaits every boundary, so it gives the finished page. React reports errors inside a boundary through `onError` instead of throwing. So the helper rejects with the first error it reports, keeping `notFound()`/`redirect()` digests testable. |

## Changes

- `src/app/admin/layout.tsx`: Suspense + `AdminArea` only (decision 1).
- `src/app/admin/admin-area.tsx` (new): `AdminArea`, `AdminAreaFallback`.
- `src/components/layout/nav.ts`: export `ADMIN_HOME` (from `ADMIN_NAV`).
- `tests/support/markup.ts`: `renderServerMarkup` (decision 8).
- `CLAUDE.md`, `docs/plans/memberships-ui.md` decision 10, and a pointer in `docs/plans/auth.md`.
- No change to `src/proxy.ts`, admin `page.tsx` files, data components, read models, actions, or
  services.

## Tests

`src/app/admin/layout.test.tsx` (new; written first, fails on `main`). It uses the session mock
from `admin-pages.test.tsx` and renders the real layout around the real admin pages.
- Pre-check shell, MEMBER and TRAINER, each of the seven pages (`renderMarkup`): no
  `nav[aria-label=Admin]`, no admin links, no `<main>`, no heading, no text. So neither the page
  heading nor the sidebar is in it. On `main` the sidebar and (list pages) the `PageHeader` title
  are in the shell, so this fails because of the bug.
- MEMBER and TRAINER (`renderServerMarkup`, marker children): rejects with
  `NEXT_HTTP_ERROR_FALLBACK;404`. On `main` it resolves with the sidebar and the marker, so this
  fails too.
- Signed out: rejects with a redirect to `/sign-in?next=%2Fadmin%2Fmembers`.
- ADMIN: the admin nav and the children render.

`tests/support/markup.test.tsx` (new): `renderServerMarkup` awaits nested async components inside
`<Suspense>` and rejects with the digest of an error thrown inside a boundary.

`src/app/admin/admin-pages.test.tsx`: unchanged; it still covers guard layer 2.

## Implementation steps

1. `docs: plan admin guard flash fix` (this file).
2. Add `renderServerMarkup` and its test, then `src/app/admin/layout.test.tsx`. Run the layout
   test on the current layout and check that it fails for the reasons above.
3. `fix: hide admin shell from non-admins`: helper, tests, `admin-area.tsx`, layout, `ADMIN_HOME`,
   and the docs:
   - `CLAUDE.md`, Membership pages bullet: replace "`admin/layout.tsx` checks nothing" with the
     gate (decisions 1–2) and the guard order (decision 7). Note the deferred `404` status
     (decision 5).
   - `CLAUDE.md`, Testing: `renderMarkup` shows the pre-check shell for async components;
     `renderServerMarkup` gives the finished render and rejects with `notFound()`/`redirect()`.
   - `memberships-ui.md` decision 10: new wording with the layout gate as layer 1, plus "Revised in
     `fix/admin-guard-flash`: the layout used to check nothing, which streamed the admin shell to
     non-admins before the 404. A real 404 status was considered and deferred: (reasons from
     decision 5)."
   - `auth.md`, the Proxy description: unchanged behaviour, plus a pointer to the revision.

   Only the touched tests run (no `/verify`), and the commit waits for your review.

## Verification

- Run `layout.test.tsx`, `markup.test.ts`, and `admin-pages.test.tsx`; `npx tsc --noEmit` on the
  touched files.
- By hand, before merge (`npm run build` with no blocking-route errors, then `npm run start`):
  - as a member, each admin URL shows the not-found UI with no sidebar or heading, also with the
    Navigation Inspector's "Pause on navigations" (the frozen shell shows only the neutral
    fallback);
  - check the `<title>` and `noindex` a member gets (decision 2's exception);
  - as an admin, navigating between admin pages still shows the page skeletons at once;
  - signed out, each admin URL still redirects to sign-in with the full path.

## Not in this PR

- A `404` status for non-admins (decision 5).
- A custom `app/not-found.tsx` (the default not-found UI is used, as now).
- `forbidden()`/`403` (still needs experimental `authInterrupts`; the auth plan uses `notFound()`).
