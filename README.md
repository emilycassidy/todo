# To-do site

Your to-do app as its own website: Vite for the page, Convex for the synced
data, Vercel for hosting. A passcode locks it. There are no accounts.

## What is in here

| Path | What it is |
|---|---|
| `index.html` | The whole app: Add, Review, workstreams, Work and Personal, packing list |
| `src/cloud.js` | Connects the page to Convex, plus the lock screen and the one-time import |
| `convex/docs.js` | The backend: passcode check, sessions, reading and saving items |
| `convex/schema.js` | The three database tables |
| `public/` | Home-screen icons |
| `vercel.json` | Tells Vercel how to build and deploy the backend with the site |

## Set it up

You need Node 22.12 or newer (`node -v` to check), plus your Convex, GitHub
and Vercel accounts.

### 1. Install

Unzip the folder, open Terminal in it, and run:

```
npm install
```

### 2. Create the Convex project

```
npx convex dev
```

Sign in when it asks, choose to create a new project, and name it (for
example `todo`). Wait until it says the functions are ready. You can then stop
it with Ctrl+C, or leave it running if you want to try the site locally in
step 3.

### 3. Optional: try it on your computer first

In a second Terminal window, in the same folder:

```
npx convex env set APP_PASSCODE "pick a long passphrase here"
npm run dev
```

Open http://localhost:5173 and type the passphrase. This local copy uses a
separate practice database, so nothing you do here shows up on the live site.

### 4. Put the code on GitHub

Create a new **private** repository on GitHub, then:

```
git init
git add .
git commit -m "To-do site"
git branch -M main
git remote add origin https://github.com/YOUR-NAME/YOUR-REPO.git
git push -u origin main
```

### 5. Set the passcode and get a deploy key (Convex dashboard)

Open your project at https://dashboard.convex.dev and switch to its
**Production** deployment (create it if the dashboard offers to).

1. Settings > Environment Variables: add `APP_PASSCODE`. Use 10 characters or
   more. A few random words is best. This is the passcode you type on each
   device.
2. Settings > General: click **Generate Production Deploy Key**, allow it to
   deploy, and copy it.

### 6. Deploy on Vercel

1. In Vercel choose Add New > Project and import the GitHub repository.
2. Under Environment Variables add `CONVEX_DEPLOY_KEY`, paste the key from
   step 5, and tick **Production** only.
3. Click Deploy. Leave the build settings alone; `vercel.json` already sets
   them.

Vercel gives you an address ending in `.vercel.app`. That is your site.

### 7. Bring your list over

Open the site, type your passcode, and a banner offers to import. Choose the
`todo-export.json` file that came with this project. Do this once, on the
live site.

### 8. Put it on your phone

Open the site in Safari on your iPhone, tap Share, then **Add to Home
Screen**. It opens full screen like an app. Type the passcode once.

## Day to day

- **Changing the app:** edit the files, commit, and `git push`. Vercel
  redeploys the site and the backend on its own.
- **Changing the passcode:** edit `APP_PASSCODE` in the Convex dashboard
  (Production). Every device is locked until the new one is typed.
- **Locking one device:** the Lock button at the top of the app.

## What the lock does and does not do

- Anyone who has both the address and the passcode can read and change the
  list. Keep the passcode long and do not reuse one from elsewhere.
- After 8 wrong tries in 15 minutes, unlocking is paused for 15 minutes for
  everyone, including you.
- Your items are stored in your own Convex project. You can see them in the
  dashboard under Data.
- `todo-export.json` holds your real tasks. `.gitignore` keeps it out of
  GitHub; leave it that way.
