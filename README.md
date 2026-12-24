# Last Look

A Claude Code plugin that checks what Claude is about to make public, and stops it when something private is in there.

![An example with made-up names: Claude runs git push, and Last Look stops it because a private word is in src/config.js and the home folder's name is in notes.md](.claude-plugin/preview.png)

Key scanners look for keys. They don't know your surname, your town, your client's name or the project you promised not to mention. Last Look checks for the words you give it, for your home folder's name (`C:\Users\yourname` ends up in more repositories than you'd think), and for common keys.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install last-look --marketplace Devx-rgb-cmd/last-look
```

From a shell:

```
claude plugin install last-look --marketplace Devx-rgb-cmd/last-look
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `Devx-rgb-cmd/last-look`, then Add plugin.

## Use

Add the words that should never go out:

```
/last-look add Rivertown
/last-look add Jo Marsh
```

Then work as usual. When Claude runs a command that would publish one of them, the command doesn't run, and Claude is told where the problem is:

```
Last Look stopped this push before it left the computer. 2 private things found:
  src/config.js line 14: your private word Ri*******
  notes.md line 3: your home folder's name
```

| Command | What it does |
| --- | --- |
| `/last-look` | Says what it is watching |
| `/last-look add <word>` | Watches for a word or a phrase of three letters or more |
| `/last-look remove <word>` | Stops watching for it |
| `/last-look words` | Shows your list |
| `/last-look check` | Checks what you haven't pushed yet, without pushing |
| `/last-look allow` | Lets the next one through without a check |

## What it checks

| When Claude runs | It reads |
| --- | --- |
| `git push`, `gh repo create --push` | Every commit it sends that this remote doesn't have yet: added lines, new file names, messages and authors, and the names and messages of branches and tags |
| `git commit ... && git push` on one line | What that commit is about to hold, too |
| `npm`, `pnpm`, `yarn` or `bun publish` | The files `npm pack` says would be in the package, and their names |
| `gh gist create` | The files in the gist |
| `gh pr`, `gh issue` and `gh release` | The text in the command, or the file it names |

The keys it knows: AWS, GitHub, Anthropic, OpenAI, Google, Slack, live Stripe keys, npm tokens and private key files.

## What it doesn't do

It only sees commands Claude runs through its Bash and PowerShell tools. A script or a git alias that pushes, an MCP tool that posts, or a push you type in another window goes past it. It reads text, so it won't find your name in a picture. Of a binary file it reads the first 4 MB, and only for words of six letters or more, because short ones turn up there by chance.

A word is found whole: `Rivertown` is not found in `RivertownOffice` or `rivertownship`, or when it is cut in two by a line break. A phrase is found with spaces, dots, dashes or a line break between its words, but not run together, so add `jomarsh` as well if you use it.

The first push to a new remote reads the whole history, since all of it is new there. `git push --tags` reads every tag again, so an old public tag with a private word in it stops that push each time. When it can't check something, such as a folder only the shell knows (`cd "$SITE" && git push`), it stops the push and says so.

It is a last look before the door. Keep using your host's own secret scanning too.

## Your words stay with you

The list is kept in Claude Code's plugin storage on your computer. The plugin makes no network requests of its own. When it stops something, Claude sees the first two letters of the word and where it was found. `/last-look words` prints the whole list in your session.

## Working on it

```
claude plugin validate .
claude plugin test .
node --import ./tests/real-git/resolve.mjs tests/real-git/run.mjs
```

The last one makes throwaway repositories and really pushes between them. It needs Node 22.18 or later, and takes a few minutes.

Made by Bagmade Apps with AI help. MIT license.
