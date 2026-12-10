# Roadmap

Ideas for after the test project, roughly in order of usefulness.

1. **Asana app with a live PR widget (needs a server).** Asana's "App Components" can show a live PR card on each task
   (like the official GitHub widget). That needs a small always-on web server for Asana to call, so it can't be done
   with GitHub Actions alone. It would replace the PR-info fields and comment.
2. **Asana webhooks instead of polling.** Changes in Asana would reach GitHub in seconds instead of up to 15 minutes.
   This also needs a server, to receive the webhooks.
3. **Multiple repos → one Asana project**, with the repo name shown on each PR line.
4. **Scale-ups for big repos.** The 15-minute run lists every issue in the repo. Big repos should filter by label or use
   a saved "last checked" time.
5. **Assignees and due dates.** Copy the PR author or issue assignee to the Asana assignee by matching emails.
6. **Subtasks for review comments**, so each requested change is a checkbox.
7. **Packaged release** (tagged `v1`, published to the GitHub Marketplace) so other repos can use
   `uses: <owner>/asana-github-sync@v1` instead of copying the code.
