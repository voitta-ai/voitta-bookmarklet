# Workspace

The workspace holds data snapshots and script files, organized in folders.

## Data snapshots (python_storage)

Snapshots are named artefacts stored under `~/Library/Application Support/Voitta Bookmarklet/backend/python_storage/<handle>/`. Each snapshot is a directory with a `meta.json` plus one or more data files.

Snapshot kinds:

| Kind | Data file | Loaded via |
|---|---|---|
| `curves` | `curves.pkl` (pandas DataFrame) | `ctx.dataframe(handle)` |
| `raw` | `raw.json` | `ctx.raw(handle)` |
| Generic file | any file | `ctx.file(handle)` or `ctx.file(handle, filename)` |

Snapshots are created by tools that download or process data (e.g. drive pickup, data imports). The model uses `list_data` to discover them and `preview_data` to inspect their shape.

## Getting a file out (download)

The user downloads saved files from the Workspace tab, not from the chat:

1. Click the folder icon in the panel's header. It opens the Workspace tab.
2. Open the folder the file was saved in, then the item (its label).
3. Click the download button next to the file. An item with a single file
   also has the button on its own row.

Text, image, audio and video files also have a preview (the eye button),
whose header carries the same download button. When a deliverable is saved,
the assistant should say where it is: "Workspace (folder icon at the top) →
<folder> → <label>".

## Scripts

Scripts live at `~/Library/Application Support/Voitta Bookmarklet/backend/scripts/<name>/code.py`.

- Script names are slugs: lowercase alphanumeric + hyphens, max 64 chars.
- Each script is a directory containing `code.py` and optionally `errors.json`.

## Folders

Scripts can be organized into folders for grouping. Folder operations:

| Tool | Action |
|---|---|
| `create_folder(name)` | Create a folder |
| `delete_folder(name)` | Delete a folder |
| `move_to_folder(script, folder)` | Move a script into a folder |
| `list_scripts(folder?)` | List scripts, optionally filtered by folder |

Folders are logical groupings only — they don't affect script execution.

## Settings location

User settings (`settings.json`) live at `~/.config/voitta-bookmarklet/settings.json`, separate from the workspace.

## Uploads

File attachments from Chainlit messages are stored at `~/Library/Application Support/Voitta Bookmarklet/backend/uploads/` and served at `/api/uploads/`.

### What the chat accepts

The attach button, drag and drop, and the file picker take images, text files (`.md`, `.txt`, `.csv`, `.json`, `.yaml`, `.xml`, `.html`, `.log` and similar), PDFs and zip archives. Pasting from the clipboard takes images only.

With an API provider (`backend/app/services/chat_attachments.py`):

- Images are sent to the model inline, as before.
- Every other file is stored as a `python_storage` snapshot of kind `chat_upload`, so `list_data` lists it and a script opens it with `ctx.file(handle)`.
- The model also gets a text block for each file: the contents of a text file, the text of a PDF (extracted with `pypdf`; a scanned PDF has none), or the member list of a zip (nothing is extracted). Inline text stops after 100,000 characters per file, and the block says where the full file is.

With the Claude subscription provider, non-image files are copied into the project's `uploads/attachments/` and the engine gets their paths.
