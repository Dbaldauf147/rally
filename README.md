# Rally

Plan events and trips with friends and family. React + Vite on Firebase
(project `rally-bd41a`), with a Capacitor iOS shell.

## Expenses

Charges that need splitting arrive from Wealth Architect — a separate app on a
separate Firebase project — and land in the `expenses` collection. Neither app
holds the other's database credentials; the whole contract between them is
`POST /api/split-expenses`, authenticated with a shared secret that only ever
lives in the two deployments' env vars.

    RALLY_INGEST_SECRET   must match Wealth Architect's copy
    RALLY_OWNER_EMAIL     whose expenses these are (optional)

An expense arrives unassigned. Putting it on an event is what makes it
splittable, because an event is where the people are — participants come from
that event's `members` map. From there the split is even or custom per person,
and people pay you back in as many instalments as they like: settling up is
a log of payments, not a checkbox. Older expenses still carry the checkbox
this replaced, and are read as "paid in full" until a real payment is logged
against that person.

Reminders are sent by an explicit click, never a cron. A ledger that nags
your friends on a schedule without you deciding to is a good way to lose
both.

`src/lib/expenses.js` holds the arithmetic, is pure, and has tests
(`npm test`) — it is the one place here where being subtly wrong costs real
money. It divides in whole
cents rather than dollars: splitting $10 three ways in floats gives shares that
add up to $9.999…, and that missing fraction becomes a balance nobody can ever
settle. Rounding to cents and handing the remainder out one cent at a time
keeps shares summing to exactly the charge, which is what makes "all square"
reachable.

Both surfaces use the same editor (`ExpenseSplitter`): the `/expenses` page
lists every charge with per-person balances, and each event has an Expenses
tab scoped to its own — plus the unassigned ones, so a charge tagged on a phone
can be pulled onto the trip you're already looking at.

## Boat events from Kismet

Kismet, the boat's own app, can mark an event *add to Rally every year*. Each
year it posts that year's occurrence to `POST /api/kismet-events`, and it
becomes an ordinary Rally event owned by `RALLY_OWNER_EMAIL`. Each year is a
**separate event**, so 2027's launch has its own RSVPs, boat-day roster and
expenses rather than sharing 2026's.

    RALLY_KISMET_SECRET   must match Kismet's copy (its own secret, not RALLY_INGEST_SECRET)
    RALLY_TIMEZONE        the boat's time zone (default America/New_York)

Kismet sends calendar dates and an optional clock time, never instants, and the
conversion happens here in the boat's time zone (`lib/kismetEvent.js`, tested):
an all-day event lands at local midnight with `allDay: true`, the same way the
event form stores one.

**Editing it here updates Kismet.** A change to the upcoming copy's name, notes,
place or dates is sent to Kismet's `POST /api/rally-edit` straight after saving
(`/api/kismet-push`, called from `useEvents.updateEvent`). A daily sweep (10:37 UTC)
catches an edit from any screen that writes Firestore itself, or one whose send
failed. Changes are detected from content, not from which screen made them: each
time Kismet writes the event, a fingerprint of those fields is stored as
`kismet.syncedHash`, and a mismatch means it was edited here since. Kismet answers
with its new revision, which is stored so nothing echoes back. Past years' copies
are never sent. If both sides change the same event, the later edit wins.

**Editing the event in Kismet updates its Rally copy**: name, dates, time, place
and notes. That includes an edit that moves it into another year (move this
December's date to November, and the next one is next year's). The upcoming copy
**moves** with it, RSVPs included, rather than a second event appearing while the
first keeps the old date. There's only ever one upcoming copy per Kismet event,
and any other upcoming copy is removed as a stale duplicate. Past years are never
moved or removed.

**Deleting the event in Kismet deletes its Rally copies that aren't over yet**
(`DELETE /api/kismet-events?board=…&eventId=…`), the same way Rally's own Delete
does. **Past years stay**, because they're the record of what happened, with RSVPs
and expenses on them. Matching is on what Kismet stamped (board and event id),
never on the title, so an event you made here by hand is never touched.
Switching the sync off in Kismet deletes nothing.

It is idempotent on `externalId`, which is one per board, event and year. Kismet
resends daily to make sure each year exists, and a resend changes nothing unless
the Kismet event was actually edited since. So a rename or a cancellation made
here survives until somebody changes the event in Kismet. Members, RSVPs, rosters
and expenses are never touched after creation. 
Each one wears a **⛵ From Kismet** badge, on its card and on the event page.
On the event page the badge links back to the Kismet board it came from, and its
tooltip says the name, dates, place and notes are kept in step with Kismet, so
that's where to change them. They're created with their dates settled
(`stage: 'finalized'`), like a yearly event from the form. Without that, every
surface would read them as still being voted on and show the date as TBD. Any
created before that was set get repaired on Kismet's next daily resend.

### Getting paid

Two ways out, both one-directional, because neither service will tell us when
somebody actually pays.

**Venmo** has no consumer API worth having — it was shut to new developers
years ago and nothing can read your transactions. What still works is a link
that opens the app with the request filled in, so what somebody owes doubles
as a charge button and the reminder email carries the same link. Handles live
on the member row (`members.<key>.venmo`), beside their phone and email.

**Splitwise** does have a real API, and a trip's charges can be pushed into a
Splitwise group with Rally's exact per-person shares. Push only: pulling
settlements back would mean a stored mapping, a cron, and a rule for who wins
when both sides change the same number — a lot of machinery for a second copy
of a ledger that already lives here.

    SPLITWISE_API_KEY   personal key from https://secure.splitwise.com/apps

The key is personal, so every write lands as whoever owns it — which is why
`/api/splitwise` is a server route and not a fetch from the browser. Without
the variable the route answers `{ configured: false }` and the section simply
doesn't appear. People are matched to a Splitwise group by email, except you:
the key's owner is matched by account, since an organiser's own member row
rarely carries an email. Anyone who can't be matched is named rather than
dropped — dropping them would make the shares stop adding up, and Splitwise
answers a bad split with HTTP 200 and an `errors` array, so every response is
read for that rather than trusted on status.

---

# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
