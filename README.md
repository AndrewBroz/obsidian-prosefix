# prosefix for Obsidian

This plugin runs [prosefix](https://github.com/andrewbroz/prosefix) on your notes. prosefix fixes spelling, style,
typos and punctuation in Markdown. It applies the fixes it is sure of. It asks you about the rest.

The plugin shows those questions in a side panel. You answer each one with a click or a key. You can also accept
every suggestion at once, look over every change, and undo a run.

The plugin works on macOS only for now. On other systems it loads, says so, and runs nothing.

## Install

1. In Obsidian, open **Settings → Community plugins**, search for **prosefix**, install it and turn it on.
2. Open the prosefix panel from the ribbon icon or the command **prosefix: Open panel**. The panel guides you
   through setup, one step at a time.
3. Paste the one command the panel shows into Terminal and press Return:

   ```
   brew install andrewbroz/tap/prosefix
   ```

   It installs prosefix and the tools it uses. If you don't have Homebrew yet, the panel first shows the command
   that installs it. The panel notices when each command has finished and moves on by itself.
4. Choose a language model, or skip this step. prosefix asks the model about the cases its rules can't settle.
   Without one, it leaves those cases to you.

If you use [uv](https://docs.astral.sh/uv/), `uv tool install prosefix` works too.

The plugin needs prosefix 0.8.0 or newer. If yours is older, the panel shows the command that updates it.

## Use

Run prosefix in any of these ways:

- the command **Fix current note**;
- the command **Fix a folder…**, which fixes every note in the folder and the folders inside it;
- **Fix with prosefix** in the menu of a note or folder in the file list;
- the buttons at the top of the panel.

Before each run, a dialog asks which English variety to use, the style guide, and whether to use the language model.
**Match the note** names the variety prosefix finds in those notes, such as "Match the note (US)", and the
**Automatic** style guide names the guide it will use, such as "Automatic (Chicago)". **More options**, closed at
first, holds the rest for this run: capital letters, keyboard characters, the style guide overrides and the checks to
include, with a link to all the settings. Turn on "Don't show this again" to skip the dialog: your choices become the
defaults in Settings, where you can change them.

After a run, the panel shows how many changes were applied and lists the open questions by note. Each card shows
the sentence with the words in question marked. It also shows the language model's suggestion, if there is one.

- Click an option to choose it, **Keep** to leave the words as they are, or **Edit…** to write your own words.
- Click a card to open the note with the words highlighted.
- **Review all** lists every change the run applied. Click a change to open the note with it highlighted.
- **Changes**, under each note the run changed, lists that note's changes in the panel. It opens by itself when
  you open the note.
- **Accept all without reviewing (may contain errors)** takes the language model's suggestion for every open
  question. Questions without a suggestion stay open. It is also a command.

prosefix remembers your answers. A later run doesn't ask the same question again.

**Flagged, not changed** lists what prosefix noticed but didn't change, such as a comma splice or three
sentences in a row that start with the same word. There is nothing to answer: edit the note yourself if you
agree, or click × to dismiss the flag. Click a flag to open the note with its words highlighted.

### Accepted words

A word prosefix changed, flagged or asked about can be right as written: a name, a term of art, a word from
another language. **Add to dictionary** adds it to the vault's accepted words, and prosefix never changes or flags
it again. It is on the popover of a spelling change or flag in the note (tables included), on a spelling question's
card, and as the book icon on a spelling flag in the panel.

On a change, it adds the word the change replaced and undoes the change. Every other spelling change from that word
in a note's latest run is undone too, every open flag about it is dismissed, and every open question about it is
answered Keep.

The words are kept in prosefix's own accept file, so the prosefix command and CI read the same list. The first word
you add creates `.prosefix/accept.txt` in the vault, and `prosefix.toml` with `accept_file = ".prosefix/accept.txt"`
if the vault has no prosefix settings file. A settings file that exists is never replaced. One without
`accept_file` gets that line added. One that already names a file keeps it, and words go there. Edit the list under
**Accepted words** in Settings.

A settings file above the vault, such as one at the root of a repository that holds the vault, still applies. But
when the vault's own settings file sets `accept_file`, it replaces that file's `accept_file` for the vault's notes,
since prosefix takes each key from the nearest file.

### Changes in the note

In live preview and source mode, the changes from a note's latest run are marked in the note. A thin bar marks
where text was deleted. Point at a mark to see what the text was and why it changed. Click the mark to keep
this open; a click elsewhere or Escape closes it. From there you can undo the change, hide its mark, or hide
every mark in the note. A spelling change or flag also has **Add to dictionary** (see [Accepted words](#accepted-words)). An undone change keeps a faint mark, with Redo. A mark goes away when you edit its words.

Marks show in tables too. Clicking a marked word in a table opens its popover instead of the cell's editor; click
elsewhere in the cell to edit it. Obsidian lines up a table's columns when you edit a cell, and the marks stay.

Flags have a dotted orange underline and a **?** after them, since nothing there was changed. Point at one to
see what prosefix flagged, and dismiss it from there. prosefix names only a flag's line, so the whole line is
marked.

The panel's **Hide marks in this note** hides them all, and then turns into **Show marks in this note** to bring
them back. Reading view shows no marks. To turn them off, use **Mark changes in notes** in Settings.

### Keys

These keys work while the panel has focus. They are not global hotkeys.

| Key | What it does |
|---|---|
| `1`–`9` | Choose that option |
| `K` | Keep the words as they are |
| `E` | Write your own words |
| `J` or `↓` | Next question |
| `↑` | Previous question |

The plugin sets no hotkeys of its own. You can add some under **Settings → Hotkeys**.

## Undo

- **Undo run** puts back every note the run changed.
- **Undo this note** puts back one note. It is next to each note in Review all, and next to each note the panel
  lists for a folder run.
- **Undo** next to a change in Review all or a note's Changes, or on its mark in the note, undoes that change alone. The note's other
  changes stay. The change stays listed as undone, with **Redo** to make it again. prosefix remembers the undo, so
  later runs on the note leave that text as it is. If prosefix can't record the undo, Review all says it may make
  the change again.
- **Undo all** next to a change undoes every change like it in the run: the same words changed the same way, such as
  each "vs." the Guardian guide turned into "v". It shows how many there are ("Undo all 5"), and each is undone as
  Undo would undo it alone. **Redo all** makes them again.

Undo this note and Undo run reverse the whole run: they put the text back, and prosefix forgets the answers and undos
you gave in that run. Answers from earlier runs stay.

If you edited a note after the run, the plugin leaves it alone and asks first. "Restore anyway" also undoes your
edits. A single change can still be undone or redone after edits elsewhere in the note. If you edited the change
itself, or the words right around it, the plugin leaves it and says so. The plugin keeps what it needs for the last 10 runs.

## Settings

- **Defaults:** which English variety to use (match the note, US or UK), the style guide, whether to use the language
  model, whether to fix capital letters, whether to write keyboard characters, whether to ask before each run, and
  whether to mark changes in notes. Keyboard characters writes quotes, apostrophes and dashes as typed (`"`, `'`,
  `--` for an en dash and `---` for an em dash), for a theme or publishing tool that converts them.
- **Style guide overrides:** the guide's rules you can change: the serial comma, commas and full stops at closing
  quotes, numbers, Oxford spelling in UK English (realize, but analyse), and whether to apply matters of taste or ask about each. Each starts
  at the style guide's rule. A note's front matter or a prosefix settings file can set them too.
- **Language model:** the model prosefix uses now, and **Change model** to choose another one.
- **Status:** whether prosefix and each of its tools is installed, with the command to install anything missing.
- **Checks to include:** one switch for each of prosefix's checks, all on at first. Turn one off to leave it out.
- **Accepted words:** the vault's accept file, one word per line, which prosefix never changes or flags. Lines
  starting with `#` are comments. See [Accepted words](#accepted-words).
- **Advanced:** how many notes to work on at once, how long to wait for the language model, where
  prosefix is, extra folders to search for it, and extra environment variables for prosefix. The last three stay
  on this device and don't sync.

## Disclosures

- **Programs outside the vault.** The plugin runs prosefix, a program installed outside your vault. prosefix runs
  its own tools: Vale, LanguageTool and typos.
- **Files outside the vault.** The plugin asks prosefix to save your language model choice. prosefix writes it to
  its config file, `~/.config/prosefix/config.toml`. Your API key is stored there too, readable only by your
  user (mode 0600). The plugin itself doesn't store the key. It passes the key to prosefix on standard input. The
  exception is a key you put under Extra environment variables yourself: the plugin keeps those in Obsidian's
  local storage on this device, and passes them to prosefix.
- **Files in the vault.** Before the plugin changes a note, it keeps a copy for undo. It also keeps a copy of the
  note as it wrote it, to find each change later. The copies are under the plugin's folder in your vault's config
  folder, in `plugins/prosefix/runs`. Adding a word to the dictionary writes the vault's accept file
  (`.prosefix/accept.txt` unless your settings name another), and creates `prosefix.toml` or adds `accept_file` to
  your settings file, as described under [Accepted words](#accepted-words).
- **Network.**
  - prosefix sends the text of the notes you fix to the language model you choose: OpenAI, Anthropic,
    OpenRouter, or Ollama on this Mac. Under Other, it can be any server whose address you enter.
  - LanguageTool runs on this Mac. prosefix talks to it on 127.0.0.1.
  - The plugin itself talks only to Ollama on this Mac (127.0.0.1:11434). It asks Ollama which models it has.
    When you click Download, it asks Ollama to download that model from Ollama's registry.
- **Accounts and costs.** OpenAI, Anthropic and OpenRouter need an account and an API key. They may charge for
  each request. Ollama is free.
- **No telemetry.** The plugin collects nothing and sends nothing about you or your use.

## License

[MIT](LICENSE)
