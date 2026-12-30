# Test stories plugin

Gives the Chrome extension's test recorder a list of your project's stories, read
from its GitHub repository. Picking an example fills in **Example being tried**
and **What should happen**. It adds no tools and no prompt, and does nothing until
you add a site.

## Set it up

The [step-by-step guide](../../../docs/10-test-recorder.md) shows this with pictures.

In the panel, open Settings (gear icon) → **Plugins** → **test-stories**:

1. Under **Yours**, add the host of the site you test, for example
   `staging.example.com`. Approve the site in the extension as usual.
2. Click the plugin's name to expand it. Enter the **Repository** (`owner/name`),
   the **Branch** (leave it empty for the repository's default branch) and the **Folder** with the pages, such as `docs/product`.
3. For a private repository, or to create issues and post comments, save a **GitHub token**.

There is one repository for all the hosts you add. Changes to the pages show up
within five minutes.

## The GitHub token and its permissions

Use a fine-grained personal access token: on GitHub, **Settings → Developer
settings → Personal access tokens → Fine-grained tokens → Generate new token**.

- **Resource owner**: the account or organization that owns the repository.
- **Repository access**: **Only select repositories**, and that one repository.
- **Repository permissions**:

| Permission | Access | For |
| --- | --- | --- |
| Contents | Read-only | the list of stories |
| Issues | Read and write | creating issues and posting results as comments; leave it out if you don't |
| Metadata | Read-only | added by GitHub |

An organization can require an owner's approval; until then the token only reads
public repositories. GitHub doesn't let outside collaborators use fine-grained
tokens for an organization's repository. They need a classic token with the `repo`
scope, which reaches every repository they can open, with write access.

A public repository needs no token for the list.

The token is kept in plain text in `settings.json` on the machine that runs the
backend. It is sent only to `api.github.com`, and is not shown to the widget or to
the site. The stories go only to the extension's own pages: neither the site nor
the widget can ask for them. A story that you add to the chat is in the chat.

## Page format

Every `.md` file directly in the folder is read. Files without stories are ignored.

```md
**Work:** [#12](https://github.com/acme/shop/issues/12)

### SR1. Search the shop

**As a** visitor, **I can** search, **so that** I find things.

*Status: Built.*

What should happen
- **SR1.1** When they search for a word, then the results have it in their
  name.
- **SR1.2** (by hand) When nothing fits, then they are told.
```

- A story is a third-level heading: capital letters, a number, a period and a name.
  It ends at the next heading of the same or a higher level.
- An example is a list item that starts with the story's number, a dot and its own
  number, in bold. Further lines of the example are indented.
- Stories whose status starts with *Planned* or *Dropped*, and examples whose text
  starts with *Dropped*, are not listed.
- The first link to an issue of the same repository on the `**Work:**` line is
  where comments are suggested to go. Without one, type the number.

## Creating an issue

After a **Failed**, the recorder shows **Create issue**, also next to each failed
step. It drafts an issue in the same repository with the example, what should
happen, what you saw, the page and a link to the story's issue. The steps are added
only if you tick the box, and pictures never are. Edit it first: the button asks for
a second click, then creates it in the name of the token's owner.

## Posting results

After a **Passed** or **Failed**, the recorder shows **GitHub comment**. It drafts
a comment with those results and your notes on them, and nothing else of the
recording: no steps and no pictures. Edit it and check the issue number. The
button asks for a second click, then posts in the name of the token's owner.
