# Aide beta: the first run, on your own Mac

## Start

Double-click **Start Aide beta.command**. A Terminal window opens and the walk opens in your browser.
The first time can take a few minutes, because it downloads what it needs.

To only look around with made-up data, double-click **Start Aide sample.command**.

You need Claude Code, signed in. If it is missing or signed out, the page says what to do and waits.

## What is real

- Your own Claude Code, and the projects you worked on with it.
- The services connected in your Claude Code.
- Your files, and only after you say yes to each step.
- Your GitHub, if the `gh` tool is signed in.
- Forms and pages open in Aide's own browser, not in yours. You press Submit yourself.

## What is a stand-in

- Aide's card and the Mac's permission boxes for the microphone, speech, accessibility and screen are drawn on the page.
  In the app they are real.
- There is no microphone. Type your answers.
- Lines without a recorded voice are read by your browser.

Your everyday Aide is left alone. It still hears the right Command key, so type here and do not hold that key.
The beta never opens your Mac's System Settings.

## What it makes

New projects are made in the folder `Aide Projects` in your home folder. They stay there after the beta stops.

## Stop

Close the Terminal window.

To go on where you stopped, run this in the folder:
`npx tsx scripts/preview/run.mts --real --continue --open`

## Where its data is

What Aide stores stays on this Mac. What Claude reads to do the work goes to Anthropic, under your own Claude account.

Everything the beta keeps is in the folder `.aide-beta` in your home folder. Each new start empties it.

There is one exception. If a change to your project still waits for Keep or Undo, or you closed the beta in the middle
of a job, the next start goes on where you were and empties nothing. The copy for Undo is in that folder.
So answer Keep or Undo before you remove the folder.
A change you kept can be undone until you close the window. After that, the beta has no copy to undo it from.
To remove it for good, stop the beta and drag that folder to the Trash.
(In Finder, press Command, Shift and the period key to see it.)

The services you sign in to during the walk stay signed in on their own side.
