# Revision sessions: decisions you can see and take back

Status: built, 2026-11-28, with prosefix 0.4.0's keeps and forgets. prosefix uses one `forget` form for answers and
keeps (contract section 2), not the two proposed below. Andrew's answers to the open questions are recorded below as
his current leaning, not settled decisions. With a prosefix before 0.4.0, undo still works within the run, and Review
all says prosefix may make the change again. The other open question (changing an answer from Review all) is still
open.

## The problem

A run applies changes and asks questions. The user then makes decisions: answers to questions, and, since per-change
undo, undos of single changes. Today the two kinds of decision behave differently, and neither is visible as a
decision:

- An answer is stored in prosefix's cache. It survives Undo run, so undoing a run doesn't undo the choices made in it.
- An undo is stored nowhere. The change leaves the run's record: its row, its count and its mark go. Nothing shows
  that it existed, and there is no Redo. Cmd-Z in an open editor brings the text back, but the plugin no longer
  knows it as a change.
- prosefix doesn't know about undos. When it runs on the note again, it makes the change again. The plugin re-runs
  prosefix on a note after each answer, so answering a question can quietly bring back a change the user undid.

## The model

**A run is a revision session.** It is what the panel shows as one run and what Review all lists. It holds the
changes prosefix applied and the questions it asked, and it records the user's decisions about both.

**A session has two kinds of decision:**

1. An **answer** to a question. As today.
2. A **verdict** on a change: kept, which is the default, or undone.

Every decision is visible in Review all, and every decision can be taken back from there.

**Decisions reach prosefix, so later runs respect them.** An answer already does. An undo becomes a "keep" record:
prosefix leaves the text at that place as it is. That holds for the re-run after an answer and for any later run on
the note.

**Reversing a session reverses its decisions.** Undo this note and Undo run put the note back as it was before the
run. They also tell prosefix to forget the answers and keeps made in that session, for those notes. Answers given in
earlier sessions stay. (Andrew's leaning: "You are reversing a session.")

**Sessions roll off.** The plugin keeps the last 10 runs, as today. When a run rolls off, its decisions stay with
prosefix as standing choices, but they can no longer be taken back from the plugin. (Andrew's leaning: rolling off
is fine.)

## Changes and their states

| State | Note text | Review all row | Mark in the note |
|---|---|---|---|
| Applied | prosefix's text | normal, with **Undo** | highlighted |
| Undone | the original text | greyed, the old text shown restored, with **Redo** | faint, with **Redo** in its tooltip |

- An undone change stays in the run's record, with its place (now the span of its `before` text). Places move with
  the text as they do today, so Redo finds it, or says plainly that the text has changed since.
- Counts read "6 changes applied, 1 undone". The panel's run line counts applied changes. "Undo this note" stays
  available while anything in the note differs from before the run.
- Redo is undo in reverse: it checks that the note still holds the original text at the place, writes the change
  back, and tells prosefix to forget the keep.

## What prosefix needs (for the prosefix session)

These extend `--decide` (contract section 2). All offsets are UTF-16 code units, as elsewhere.

1. **Keep a change's text.** A decision entry for a change rather than a question:
   `{"path": …, "keep_change": {"check": …, "before": …, "after": …, "start": …, "end": …}}`. `start` and `end` are
   the span of `before` in the note's current text, which is the undone text. prosefix stores the keep with the
   note's path and the words around the place, as it stores an answer's place (0.3.1). On a later run, a change with
   the same `check`, `before` and `after` at that place is not made. The run reports no change there.
2. **Forget decisions.** `--decide` takes `{"path": …, "forget": <key>}` for an answer, and
   `{"path": …, "forget_keep": {…same fields…}}` for a keep. Redo uses the second. Undo this note and Undo run use
   both, for every decision made in the session.
3. **Name the decision.** `--decide`'s reply lists a key for each decision it wrote, so the plugin can forget exactly
   those later. (For answers this is the question's key. Keeps need a key of their own.)

The scope of a keep is that exact place in that note (Andrew's leaning). A later feature could let a user make rules
per note or per session, such as "never curl quotes in this note". That is out of scope here.

## What the plugin does

- **Undo one change:** revert the text, as today, but mark the change undone instead of dropping it. Send a keep to
  prosefix and record the key on the change.
- **Redo:** write the change back, mark it applied, and send `forget_keep`.
- **Answer:** as today. Record the answer's key on the session, for forgetting it later.
- **Undo this note / Undo run:** restore the snapshot, as today, then send `forget` and `forget_keep` for that note's
  recorded decisions. If prosefix can't be reached, the note is still restored. The panel then says the answers are
  still remembered, with Show details.
- **Review all:** applied and undone rows in their order in the note, each with Undo or Redo. Answers given in the
  session are listed with the changes they made, tagged "Your answer", as today.

## Open questions

- Should Review all also let the user change an answer (open the question again), or only show it?
- When prosefix is older than the version with keeps, Undo still works within the session but can't stick. Should
  the row say so ("prosefix may make this change again"), or should the plugin require the new version?
