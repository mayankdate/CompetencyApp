# Release test checklist

Run before every deploy. Use a **test interviewer ID starting with TEST** so
test rows can be deleted from the database. Tick every line; if one fails,
don't deploy.

Automated part (if Node + Playwright are available): serve the repo on port
8765 and run `node tests/smoke-test.js`. All lines must say `ok`.

## A. Laptop Chrome, phone-sized view (DevTools → device toolbar → Pixel)

- [ ] Fresh browser profile: **Set up this phone** appears; saving setup works.
- [ ] Start with mismatched IDs → refused. Matching IDs → form opens.
- [ ] Fill some fields, reload the page → home shows **Unfinished assessment**;
      Continue restores the values.
- [ ] Browser Back button on the form does not leave the form.
- [ ] ☰ opens the app menu; **Interviewer options** opens the yellow panel.
- [ ] Double-tap **Submit record** → only one record is saved.
- [ ] Home shows the saved count; with internet + correct password it turns
      green "All … sent". Check the row in Supabase `submissions`.
- [ ] **Send now** again → still one row in Supabase.
- [ ] Wrong password (Change setup) → orange "waiting", red "Wrong sync password".
- [ ] **Save backup file** downloads `competency_<phone>_<date>_<N>records.csv`;
      it opens in Excel/R with one row per assessment and no password inside.
- [ ] **Clear this phone** refuses while anything is unsent.
- [ ] DevTools → Network → Offline, reload → app still opens and saves.
- [ ] Version at the bottom matches `APP_VERSION`; says **works offline ✓**.

## B. Real low-end Android phone (the model the field team uses)

- [ ] Install to home screen from Chrome; the icon appears; opens full-screen.
- [ ] Red "may delete app data" warning is gone after install.
- [ ] Airplane mode: complete 3 assessments; all saved.
- [ ] Mid-assessment: lock screen, wait 1 min, unlock → still on the form.
- [ ] Mid-assessment: swipe the app away / restart the phone → Continue works.
- [ ] Turn internet back on → records send by themselves within ~2 minutes.
- [ ] Open via a `?rid=TEST-123` link → ID pre-filled.
- [ ] Backup file appears in Downloads and can be shared via WhatsApp/email.

## C. After deploy

- [ ] Each phone: open online once, close, reopen → new version number shows.
- [ ] Delete test rows: `delete from submissions where interviewer_id like 'TEST%';`
