# Axitome

## IndexNow

IndexNow notifies Bing, Yandex, Seznam, and Naver that URLs are available to crawl. Bing also shares those submissions with DuckDuckGo and several AI search tools. No account is required.

The key is `public/c17704a20af319b4fa37f1dfce6d8f1c.txt`. That directory is the site root, so it is served at `https://www.axitome.com/c17704a20af319b4fa37f1dfce6d8f1c.txt` and the file contains only the key. There is no `vercel.json` rewrite or SPA fallback in front of it.

The daily tweet workflow submits the homepage and that day's quote page after the tweet steps. The step logs the HTTP status, treats 200 and 202 as success, and cannot fail or delay the tweet.

After this is merged and the production deploy is serving the key file, submit the full sitemap once:

```bash
gh workflow run "Daily Quote Tweet" --repo Dichotomyofcontrol/axitome -f indexnow_full=true
```

That dispatch only runs the IndexNow submission. It does not post a tweet. From a checkout, the same submission is `node scripts/indexnow.js full`.
