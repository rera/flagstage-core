<!-- copy-review: required before announce -->

# Flagstage Core documentation

Flagstage Core is the self-hosted edition. An organization runs accounts. An account runs sites. People import a site, request changes in chat, preview them, and publish.

| Guide                                            | What it covers                              |
| ------------------------------------------------ | ------------------------------------------- |
| [Getting started](getting-started.md)            | Local evaluation stack, then the first site |
| [Development](development.md)                    | Local app, tests, and the config file       |
| [Configuration](configuration.md)                | Every environment variable                  |
| [Architecture](architecture.md)                  | Processes, storage, and the static plane    |
| [What happens when](design/what-happens-when.md) | Builder cases: time limit, locks, undo      |
| [App chrome](design/app-chrome.md)               | Sidebar, page layout, and brand color       |
| [Deploy on AWS](self-hosting/aws.md)             | CloudFormation, step by step                |
| [Single VM](self-hosting/single-vm.md)           | Compose, evaluation only                    |
| [Account admins](account-admins.md)              | Invite the people who run an account        |
| [Roles](roles.md)                                | Who can do what                             |
| [DNS checklist](domains.md)                      | What each record and status means           |
| [Importing](importing.md)                        | How a crawl becomes a snapshot              |
| [Write your own importer](importers.md)          | Register a source and its detector          |
| [Contentful importer](contentful-importer.md)    | Import a Contentful space                   |
| [Consume Core as packages](packages.md)          | Published packages, site-private plugins    |
| [Consumer images](consumer-images.md)            | Your config and brand on a Core image       |
| [Branding](branding.md)                          | Replace the Flagstage name and logo         |
| [Write a plugin](plugins.md)                     | Hooks, settings, secrets, and discovery     |
| [Images](images.md)                              | Sizes, modern formats, and lazy loading     |
| [SEO](seo.md)                                    | Tags, canonicals, sitemaps, and robots.txt  |
| [Alerts](alerts.md)                              | Site-wide notices and their JSON file       |
| [Headless JSON feeds](feeds.md)                  | Per-type JSON feeds                         |
| [Upgrading](upgrading.md)                        | Versions and breaking changes               |
| [Backup and restore](backup-restore.md)          | Database and files                          |
| [Troubleshooting](troubleshooting.md)            | Common failures                             |
| [FAQ](faq.md)                                    | Short answers                               |

There is no docs site yet. These markdown files are the documentation.
