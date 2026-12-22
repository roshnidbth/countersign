# Countersign privacy policy

_Last updated: 22 December 2026_

Countersign is an Atlassian Forge app. It runs entirely on Atlassian's Forge platform ("Runs on Atlassian" eligible): it has no servers of its own and sends no data outside Atlassian.

## What Countersign stores

Countersign stores the following in Forge storage, which Atlassian hosts in the same region as your Jira site:

- **Mandates**: which agent may do what, in which project or work item, until when, the reason given, and the Atlassian account ID and display name of the person who granted or revoked it.
- **Countersign requests**: what an agent asked to do, its rationale, the suggested approver's account ID and display name, and who approved or declined it and when.
- **Gateway records**: changes Countersign made in Jira on an agent's behalf, with the agent's name and the account ID and display name of the person operating it.
- **Reviews and audit trail**: who acknowledged or reverted an agent change, and Countersign's own log of grants, approvals, declines and revocations.
- **Settings**: your Countersign settings, including any accounts an admin marked as bots.

Countersign also keeps one small property on each Jira work item that agents have changed or asked to change, so that you can search for it in Jira: how many agent changes there are, how many nobody signed for, how many requests are waiting, and the account ID of the person who signed last and when. Anyone who can see the work item can read it.

Countersign reads Jira work items, change history, comments, projects, versions and users, and Teamwork Graph data (goals, teams), with the permissions of the person using it. It writes to Jira only when a person approves a change or when an agent acts under a person's mandate, and it can create Confluence pages when you publish a report. If you download a CSV, your own browser makes the file.

## What Countersign does not do

- It does not send data to any third party or to the developer.
- It does not use Forge LLMs or any external AI service. The Countersign Rovo agent runs on your site's Rovo.
- It does not sell or share personal data.

## Retention and deletion

Data stays in your site's Forge storage while the app is installed. Uninstalling Countersign removes its app storage according to Atlassian's Forge data retention rules. The property on work items stays with the work item in Jira.

## Contact

Questions or requests: open an issue at https://github.com/roshnidbth/countersign/issues
