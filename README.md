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
| `git push`, `gh repo create --push` | Every commit on the current branch that no remote has yet: added lines, file names, messages and authors |
| `npm`, `pnpm`, `yarn` or `bun publish` | The files `npm pack` says would be in the package |
| `gh gist create` | The files in the gist |
| `gh pr`, `gh issue` and `gh release` | The text in the command, or the file it names |

The keys it knows: AWS, GitHub, Anthropic, OpenAI, Google, Slack, live Stripe keys, npm tokens and private key files.

## What it doesn't do

It only sees commands Claude runs through its Bash and PowerShell tools. A script that pushes, an MCP tool that posts, or a push you type in another window goes past it. It checks the branch you're on, so `git push --all` can send branches it hasn't read. It reads text, so it won't find your name in a picture.

It is a last look before the door. Keep using your host's own secret scanning too.

## Your words stay with you

The list is kept in Claude Code's plugin storage on your computer. The plugin makes no network requests of its own. When it stops something, Claude sees the first two letters of the word and where it was found. `/last-look words` prints the whole list in your session.

## Working on it

```
claude plugin validate .
claude plugin test .
```

Made by Bagmade Apps with AI help. MIT license.
