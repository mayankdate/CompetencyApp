# CompetencyApp

A mock health-record web app used to measure how well frontline health
workers (ASHAs, ANMs) in Meghalaya use digital health apps. It works
offline on Android phones and installs from a web link, so there's no app store.
It contains **synthetic data only**.

Live app: https://mayankdate.github.io/CompetencyApp/

---

## For supervisors: setting up a phone (once, at training)

1. Connect the phone to the internet and open the link above in **Chrome**.
2. Tap **Install app on this phone** (or Chrome menu ⋮ → *Add to Home screen*
   / *Install app*). Always open the app from the home-screen icon after this.
3. Close the app and open it again from the icon. At the bottom it should say
   **works offline ✓**, and the red warning about deleting data should be gone.
4. Fill in **Set up this phone**: the interviewer's ID and the sync password.
5. Write down the **Phone code** shown at the top, next to the interviewer's name.

## For interviewers: every assessment

1. Open the app from its home-screen icon.
2. Type the **Respondent ID** from the main survey, twice. If the main survey
   opened this app for you, the ID is already filled in; just check it.
3. Tap **Start assessment** and hand the phone to the health worker.
4. When they finish, they tap **Submit record**, or you open
   ☰ → **Interviewer options** → **End & save**.
5. The home screen says **Assessment saved on this phone.** Done.

**If anything goes wrong** (phone locks, a call comes in, the app closes, the
battery dies): open the app again and tap **Continue this assessment**.
Nothing is lost.

**Sending data:** it happens automatically whenever there's internet. The
home screen shows either **✓ All N assessments sent to the server** (green) or
**N waiting to send** (orange). If it stays orange, connect to the internet and
tap **Send now**. A red message explains any problem.

## For supervisors: end of each day

1. Make sure each phone shows the green **✓ All … sent** line.
2. **Supervisor tools → Save backup file (CSV)**. Send the file (from the
   phone's Downloads folder) to the research team.
3. Never uninstall the app or clear Chrome's data on a phone that has
   unsent records.

---

## How it keeps data safe

- Every change during an assessment is autosaved on the phone.
- Finished assessments are saved on the phone first and checked, then sent
  to the central database automatically. Sending twice can't create
  duplicates.
- Each record carries a unique ID, the respondent ID, the interviewer ID, the
  phone code, the app version, and start and end times.
- The app runs fully offline after the first visit. All files are hosted
  with the app; nothing comes from other websites.
- "Clear this phone" only works once everything has been sent, and it saves a
  backup file first.

## Linking from ODK / Survey Solutions

Open the app with the respondent ID in the link:
`https://mayankdate.github.io/CompetencyApp/?rid=<RESPONDENT_ID>`
The app fills in the ID and the interviewer confirms it before starting.

## For developers

Read [CLAUDE.md](CLAUDE.md) (architecture, data model, versioning rules) and
run [docs/TESTING.md](docs/TESTING.md) before every deploy. Database setup and
secrets are kept outside the repo in the git-ignored `private/` folder.

Deploying: GitHub Pages serves the `main` branch root. Push to `main`, wait
1–2 minutes, then open the app online once on each phone and reopen it to
pick up the new version (the version number is shown at the bottom of the home
screen).
