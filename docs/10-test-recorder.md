# Test recorder: step-by-step guide

The test recorder is for people who try a website by hand. It notes your steps,
takes pictures, and lets you mark what passed and what failed. The assistant can
help you get ready for a test and can judge the result with you.

This guide goes from nothing to a first recorded test. You can also open the
assistant and write: *"Guide me through setting up the test recorder, one step at
a time."* It can read this page. The site in the pictures is made up.

| Part | Needed for |
| --- | --- |
| 1. The Chrome extension | everything |
| 2. A model for the assistant | the chat, **Help me get ready**, **Ask in chat** |
| 3. Stories from GitHub | picking a test from a list, posting results |
| 4. A first test | |

You need a running Voitta backend. The [README](../README.md) shows how to start one.

The site you test has to be on `https`, or on your own computer (`localhost` or
`127.0.0.1`). On any other `http` site the assistant opens, but can't record.

## 1. Install the Chrome extension

You need Chrome 135 or later, and 138 or later for step 4.

1. Download `voitta-extension-X.Y.Z.zip` from the
   [releases](https://github.com/voitta-ai/voitta-bookmarklet/releases), in the
   version of your backend, and unzip it to a folder that you will keep. If you
   just started the backend with Docker as in the README, that is the latest one.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the `voitta-extension` folder.
4. On the extension's card, click **Details** and turn on **Allow User Scripts**.
   The assistant needs it to click and type on some sites.
5. Chrome keeps new extensions behind the puzzle piece in the toolbar. Click it,
   then the pin beside Voitta, so that the Voitta icon stays in the toolbar.
6. Open the site you want to test, click the Voitta icon, and click **Allow**. The
   assistant opens beside the page.

**To update:** replace the files in the same folder with those of the new release,
click the reload arrow on the card, and reload your page. Don't click **Remove**:
that deletes your recordings.

## 2. Choose a model

Without a model, the panel may open on Settings. Otherwise click the gear icon in
the panel. Pick a provider.

- **With an API key:** paste the key and click **Save**.
- **With a Claude Pro or Max subscription:** choose **Claude (subscription)** and
  click **Save**. Run `claude setup-token` in a terminal and approve it in the
  browser. Write any message in the chat; it then opens a box for the token. Paste
  the token there, not into the chat. A token in a shell profile is not picked up.

You can record without a model. Only the chat needs one. The arrow (←) at the top
of the panel goes from Settings back to the chat.

## 3. Connect your stories (optional)

If your project keeps its stories in a GitHub repository, the recorder can list
them. Without this you type what you are testing.

![The settings of the test-stories plugin](images/recorder-settings.png)

Click the gear icon, open **Plugins** and click **test-stories**. Then fill in:

| Setting | What to enter |
| --- | --- |
| **Yours** | The site you test. Open it and click **Use current tab**, or type its host and click **Add**. The list appears only on these sites. |
| **Repository** | `owner/name`, for example `acme/shop` |
| **Branch** | Leave it empty for the repository's default branch |
| **Folder with the story pages** | For example `docs/stories` |
| **GitHub token** | Needed for a private repository, and to post results. Paste it and click **Save token**. |

**Extra tools from MCP servers** has nothing to do with the recorder. Leave it alone.

### Make the GitHub token

On GitHub, open **Settings → Developer settings → Personal access tokens →
Fine-grained tokens → Generate new token**.

| Field | Choose |
| --- | --- |
| Resource owner | the owner of the repository |
| Repository access | **Only select repositories**, and that one repository |
| Permission **Contents** | **Read-only** |
| Permission **Issues** | **Read and write**, only if you want to create issues or post results |

GitHub adds **Metadata: Read-only** itself. An organization may have to approve the
token first. Special cases, how the token is stored, and how a story page must
look: [test stories plugin](../plugins/test-stories/docs/test-stories.md).

## 4. Record a first test

### Pick what you test

Click the red circle at the top of the panel. While Settings is open it is hidden:
click the arrow (←) first. Pick an example from the list, or
type what should happen.

![An example is picked in the recorder](images/recorder-picked.png)

### Get ready

If you know where to start, skip this. Otherwise click **Help me get ready**. The
first time, Chrome asks for access to this site: allow it, so that the panel can
come back after a page loads.

This sends a message to the assistant. It looks at the page and tells you where to
start and what has to exist first, such as a listing. Then it asks what it needs to
know, one short question at a time. Pick an answer or type your own under
**Other…**; at the end you can change your answers before you send them. It is told
to open pages or create things only after you say yes, and to leave the test itself
to you.

![The assistant says what the test needs and asks in short steps](images/recorder-get-ready.png)

When it opens another page, the panel, your picked example and the chat come back.
Write `continue` if something is left to do.

### Record

1. Click **Start recording**. A bar in the page shows that it is running.
2. Do the test as a user would. The panel lists your steps.
3. Write what you saw, then click **Passed** or **Failed**.
4. If you are unsure, click **Ask in chat**. It adds the steps and the ticked
   pictures to your message. Nothing is sent until you send it.
5. Click the square **Stop** button.

![A recording is running](images/recorder-recording.png)

What you type is left out: text fields are painted over in the pictures. Everything
else on the page is in them, also what you choose in a drop-down or a checkbox, so use a demo account and made-up data.

### Pass on the result

- **Download** gives you a zip with a report and the pictures.
- **Create issue** appears after a **Failed**, if your repository is set up (part 3). It
  drafts a new issue with what should happen and what you saw. Edit the title and the
  text. You can add the steps; pictures are never added. The button asks for a second
  click, then creates the issue in the name of the token's owner. Each failed step in
  the list has the same button.
- **GitHub comment** drafts a comment with your results and notes, without pictures.
  Check the text and the issue number. The button asks for a second click, then
  posts in the name of the token's owner.

![The draft of a GitHub comment](images/recorder-comment.png)

## If something doesn't work

| What you see | What to do |
| --- | --- |
| No Voitta icon | Click the puzzle piece in Chrome's toolbar, then the pin beside Voitta. |
| No red circle | If Settings is open, click the arrow (←). Otherwise open the assistant with the extension, not a bookmarklet, and update the extension. |
| "Only permissions specified in the manifest may be requested" | The site is on `http`. Test it on `https`, or on your own computer. |
| No list of stories | Check that this site is under **Yours**, and check the repository, the folder and the token. |
| No **Help me get ready** | Pick an example or fill in **What should happen**. |
| The message waits in the box instead of being sent | The assistant was busy or has no model yet. Send it yourself when it is ready. |
| The panel is gone after a page load | Click the Voitta icon. On another site, such as a sign-in page, it stays away until you are back. |
| The chat asks for a Claude token again | Run `claude setup-token` again and paste the new token in the box. |
| The status dot stays grey | The backend is not running, or it is older than the extension. |

More on what is recorded and where it is kept:
[extension/README.md](../extension/README.md#recording-a-test).
