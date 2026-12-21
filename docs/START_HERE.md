# Start here

This guide is for you if you have never seen a payment system, the Go
language, or a simulator. It explains every word the first time it uses
it. Read it from the top. The [README](../README.md) is the short version
for engineers; this guide links to it instead of repeating it.

## 1. What this is

Think of sending money to a friend from your phone. Your bank takes the
money out of your account. Your friend's bank puts it into theirs. A
company in the middle passes the messages between the two banks. That is
a **payment**.

Now imagine the messages travel by post, and the post is unreliable:

- a letter can get **lost**;
- a letter can arrive **twice**;
- letters can arrive **late** or in the **wrong order**;
- a bank's office can **close suddenly** in the middle of writing in its
  books, and open again later.

The hard part is not moving money when everything works. The hard part is
making sure that, whatever goes wrong, money is never **lost** (taken from
you but never given to your friend) and never **duplicated** (given to your
friend twice, or created from nothing). Every party must also end up
agreeing on what happened.

Switchyard is a small payment system built to show that this can be done,
and to check it. The money is fake. It is a working model, not a real bank.

## 2. The ideas, one paragraph each

**Switch.** The company in the middle. It receives a payment request,
asks the payer's bank to set the money aside, asks the payee's bank to add
it, and then tells the payer's bank to finish taking it. It keeps a note
of where each payment is, called its **state** (for example
`DEBIT_RESERVED`, "the money is set aside", or `COMPLETED`).

**PSP** (payment service provider). The app or company you, the customer,
talk to. It takes your request, gives it to the switch, and tells you the
result. It also makes sure that if you press "pay" twice by accident, you
pay once. It does this with an **idempotency key**: a label you attach to a
request, so that the same label sent again means "the same payment", not a
new one.

**Bank.** Holds accounts and their balances. In Switchyard there are two
banks, `bank1` and `bank2`. One is the **payer bank** (the money leaves
it) and the other the **payee bank** (the money arrives there).

**Ledger.** A bank's book of accounts. Every movement of money is written
as a **posting**: an amount taken from one account and added to another,
so the total never changes by itself. This is called **double-entry**
bookkeeping. A bank that writes "take 10 from A" must also write "add 10
to B".

**Seed.** A number that decides every random choice in a run: which
message gets lost, when a bank crashes, how late a letter is. The same
seed always gives exactly the same run. That is what lets you replay a
problem as many times as you like.

**Simulator.** A program that runs the PSP, the switch and the banks
together on one computer, with a pretend network and a pretend clock. It
can run thousands of payments per second and decide, from the seed, what
goes wrong.

**Fault.** Something going wrong on purpose: a lost or duplicated
message, a delay, a crash, a clock that is wrong. A **fault profile** is a
mix of faults, for example `calm` (none), `lossy` (lost messages) or
`crashy` (crashes).

**Invariant.** A rule that must always be true, whatever faults happen.
For example: "the total of all money never changes" or "a payment is
never both completed and cancelled". Switchyard checks eleven of them on
every event of every run. A broken invariant is called a **violation**.
They are listed in [INVARIANTS.md](INVARIANTS.md).

**Injected bug** (also called a **mutation**). A small mistake put into
the code on purpose, switched on by a name such as `M05`. If the checkers
are good, they should notice the mistake and report a violation. This is
how the project shows that its checks actually catch real errors, not
only the errors they were written for.

## 3. A five-minute tour of the live demo

Open <https://switchyard-2td.pages.dev> in a desktop browser. Everything
runs in your browser; nothing is sent anywhere.

1. **The Recorder** opens first and starts playing a short story by
   itself: one payment moving between the stations. Press the **pause**
   button (two bars, under the yard) to stop it so you can look. The picture is drawn like a railway
   signal box, called **the yard**. Each party (client, PSP, switch,
   bank1, bank2) is a **station**. Each message is a **car** that travels
   along the track. The small light at each station is a **signal** that
   shows that party's state, with the state's name beside it.
2. Under the yard there is a **caption**, one sentence for the current
   step, with a counter such as `step 7 of 30`. Beside it are two arrow
   buttons, `<` and `>` (hold the mouse over them to see their names,
   **Previous story step** and **Next story step**). While paused, press
   `>` a few times and watch a car move and a signal change.
3. Press **What am I looking at?** at the top right of the yard. A key
   opens under the yard and explains every mark on it. Some of its words
   (outbox, state machine) are explained in [PROTOCOL.md](PROTOCOL.md);
   you do not need them yet.
4. Press **Watch a bug get caught** (top right of the page). This plays
   story 5. A bug has been injected: bank2 forgets to write down that a
   payment was cancelled. A late message then adds money that the payer
   still has. The story plays by itself for about 20 seconds; at its last
   step the yard turns red and stops. The panel on the right names the
   broken invariant and the steps that led to it.
5. Only then a button **Same run without the bug** appears. Press it. The same late message now hits a
   **clamp** (the note the bank wrote) at bank2 and is turned back. No
   money is created.
6. Just under the yard is the **train graph**, a chart with no title:
   one row per station, time running left to right, and every message
   drawn as a line from the station that sent it to the one that got it.
   Further down, The **Departures** board lists every message
   of the payment as a row of letter tiles; click a time to jump to that moment.
7. Open **Hunt** at the top. Pick an injected bug and press the
   **Hunt** button. Your browser runs many seeds until one breaks an
   invariant, usually within a second or two, and then opens the seed it
   found in the Recorder by itself.
8. Open **Bugs** to see every injected bug, which invariant catches it,
   and how quickly. Open **Guide** for a longer explanation of the
   protocol and the yard.

## 4. Setup from nothing

You need four tools:

- **git**, to download the code;
- **make**, to run the project's commands;
- **Go** 1.27 or newer, the language of the protocol, the simulator and
  the server;
- **Node.js** 24 or newer with **npm**, for the web app.

Every block below is meant to be copied into a terminal one line at a
time. A line that starts with `#` is a comment; you do not need to type
it.

### Windows: use WSL

WSL (Windows Subsystem for Linux) runs a real Linux inside Windows. The
project's scripts need Linux or macOS.

1. Open **PowerShell** as administrator (right click, "Run as
   administrator") and run:

   ```powershell
   wsl --install -d Ubuntu-24.04
   ```

   Restart Windows when it asks. After the restart a window opens and asks
   for a Linux user name and password. Choose any; you will need the
   password for `sudo` (a command that runs one line as administrator).
   This takes 5 to 15 minutes.
2. From now on, open **Ubuntu** from the Start menu and type every
   command of this guide in that window, including the `git clone` below,
   never in PowerShell. Keep the code inside Linux (in your Linux home
   folder, `~`), not under `/mnt/c`: it is much faster there.

### Linux (Ubuntu 24.04) and WSL

These steps are written for Ubuntu 24.04. Other Linux systems work too,
with their own package manager; only the PostgreSQL helper in section 5
needs Ubuntu 24.04.

```sh
sudo apt update
sudo apt install -y git make curl build-essential
```

Install Go into your home folder (the `go` package in Ubuntu is often too
old). For an ARM computer, replace `amd64` with `arm64` in both lines
that name the file, and expect `linux/arm64` in the output. `rm -rf`
removes an older Go there first, since unpacking over one breaks it:

```sh
curl -LO https://go.dev/dl/go1.27.5.linux-amd64.tar.gz
mkdir -p ~/.local
rm -rf ~/.local/go
tar -C ~/.local -xzf go1.27.5.linux-amd64.tar.gz
echo 'export PATH="$HOME/.local/go/bin:$HOME/go/bin:$PATH"' >> ~/.bashrc
source ~/.bashrc
go version
```

You should see `go version go1.27.5 linux/amd64`. The second line,
`echo ... >> ~/.bashrc`, tells your terminal where to find `go` from now
on (it adds the folder to your `PATH`, the list of folders searched for
commands); `source ~/.bashrc` applies it to the window you have open.

Install Node.js with nvm, a tool that installs Node.js into your home
folder:

```sh
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.bashrc
nvm install 26
node --version
```

You should see a version that starts with `v26`. Both installs take about
two minutes.

### macOS

First the Apple command line tools, which include git and make:

```sh
xcode-select --install
```

A window opens; press **Install** and wait until it says the software
was installed (5 to 15 minutes). Then install Homebrew, a tool that
installs other tools:

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

At its end it prints "Next steps" with one or two lines that start with
`echo` or `eval`. Copy and run exactly those lines, or `brew` is not
found. Then install Go, Node.js and a newer bash (macOS ships bash 3.2;
the project's scripts need bash 4 or newer):

```sh
brew install go node bash
go version
node --version
bash --version
```

`go version` should print 1.27 or newer, `node --version` 24 or newer
and `bash --version` 5 or newer. If Homebrew's Go is newer than
1.27.5, that is fine: Go downloads the exact version the project uses by
itself the first time you build.

### Download the project and prepare it

The same on every system:

```sh
git clone https://github.com/shAsh-cy/switchyard.git
cd switchyard
make tools
make web-install
make hooks
make check-fast
```

What each line does and how long it takes on a laptop:

| Command | What it does | Time |
|---|---|---|
| `make tools` | installs the project's checking tools (linter, vulnerability scanner, secret scanner) into `~/.cache/switchyard/bin` | 2 to 5 minutes |
| `make web-install` | installs the web app's libraries into `web/node_modules` | about 1 minute |
| `make hooks` | installs a check that runs when you make a commit | instant |
| `make check-fast` | checks formatting and builds everything | about 1 minute |

`make web-install` may print `npm warn deprecated ...` lines; those are
notices, not failures. `make check-fast` prints a few `go vet` and
`go build` lines and then stops without a message: that is success. It
must not print a line that says `Error` or `FAIL`. If it does
show one, see [When something goes wrong](#9-when-something-goes-wrong).

## 5. Running it

All commands start in the `switchyard` folder.

### The web app

```sh
make wasm
cd web
npm run dev
```

`make wasm` compiles the simulator for the browser (20 to 30 seconds). The
last command prints a line with `Local:   http://localhost:5173/`. Open that
address in your browser. You see the same app as the live demo. Stop it
with `Ctrl+C` in the terminal, then go back with `cd ..`.

A **port** is the number after the colon in an address: it tells
programs on the same computer apart. If another program already uses
5173, start the web app on another one, for example
`npm run dev -- --port 5180`, and open `http://localhost:5180`.

### One seed from the command line

```sh
make sim SEED=42
```

It prints the fault profile (`swarm`, which mixes every kind of fault),
the faults the seed chose (the long line that starts with `latency`),
the number of events and payments, and ends
with `no violation`. It takes a few seconds. Try other numbers.

To see every event of a small run, one per line, use `replay`. This one
is the run of the Recorder's first story, **A clean payment**: one
payment from bank1 to bank2, with no faults (`calm`):

```sh
go run ./cmd/switchyard-sim replay --seed 1 --profile calm --payments 1 --accounts 1 --banks 2 --fault-phase 1s
```

The first event, `Phase fault`, only marks the start of the part of the
run where faults may happen; with `calm` none do. Each line is one
event: its number, the pretend time, the station, and
what happened, for example `Send DebitReserve to bank1` or
`Transition txn 1 INITIATED -> DEBIT_RESERVED`.

### The tests

```sh
make check
```

This is the full check that every change must pass: style, all Go tests,
the determinism test (the same seed gives the same result twice), a 60
second simulator search that must find no violation, and the web app's
tests and build. It takes 5 to 15 minutes. Near the end it prints the
size of the web app (`initial JavaScript: ... KB gzip (budget 180.0 KB)`,
where gzip is the compressed size sent to a browser and the budget the
most allowed), then a few more lines. It passes when it ends without
`Error`, `FAIL` or a line that starts with `make: ***`. A warning about
`chunkSizeWarningLimit` is expected.

### The sandbox API

The **sandbox API** is a real server that runs the same payment code and
answers web requests. It stores its data in PostgreSQL, a database.

The easiest way, with no database, keeps everything in memory:

```sh
go run ./cmd/switchyard-server serve -dev
```

It prints a warning that it generated secret keys for this run only
(expected with `-dev`), then a line with `"msg":"listening"`,
`"addr":":8080"` and `"database":false` (the data lives in memory and is
gone when it stops). To use another port, start it as
`SWITCHYARD_ADDR=127.0.0.1:8090 go run ./cmd/switchyard-server serve -dev`.
In a second terminal (`curl` sends a web request from the command line;
`-X POST` asks the server to create something; if you changed the port,
change `8080` in the address to match):

```sh
curl -s -X POST http://127.0.0.1:8080/v1/sandboxes
```

The answer is a small JSON document (text in `{ "name": value }` form)
with an `api_key` and six accounts, two in each of the API's three
banks. The key is what a program sends to make payments in this sandbox;
the web app's **Sandbox** page shows every request as a `curl` command
you can copy, and [api/openapi.yaml](../api/openapi.yaml) describes them
all. Stop the server with `Ctrl+C`.

To run the server and the web app together, with a real database that is
created and deleted for you:

```sh
make dev
```

This needs PostgreSQL 16. On Ubuntu 24.04 or WSL, install it into your
home folder first with `./scripts/install-local-postgres.sh` (no `sudo`
needed; on other Linux systems, use Docker or the in-memory server
above). On macOS, `brew install postgresql@16`, then start `make dev` as
`PG_BIN=$(brew --prefix postgresql@16)/bin make dev`. With Docker
installed, `make dev` uses it instead. When it prints `web app on
http://localhost:5173`, open that address and choose **Sandbox** at the
top: it says `Connected to http://127.0.0.1:8080` and lets you create a
sandbox and send payments. `make dev` always uses ports 5173 and 8080:
stop any other web app or server first.

## 6. Where things live

```text
cmd/            the programs you run
  switchyard-sim/     the simulator's command line
  switchyard-server/  the sandbox API server
  switchyard-wasm/    the simulator compiled for the browser
internal/       the code those programs share
  core/               the payment protocol itself: psp, switching (the switch), bank, ledger
  sim/                the simulator: pretend network, clock, crashes, faults
  invariant/          the eleven checks
  trace/              how a run is recorded, event by event
  memstore/, pgstore/ where actors keep their data: in memory, or in PostgreSQL
  runtime/, api/      the real server around the protocol
web/            the web app (React, TypeScript)
  src/engine/         everything that is not drawing: reading runs, captions, the yard's layout
  src/ui/             the screens
docs/           the explanations: protocol, invariants, decisions (adr/)
testdata/seeds/ seeds worth keeping, including the stories of the Recorder
```

Read the code in this order:

1. [docs/PROTOCOL.md](PROTOCOL.md): the messages and states, in words.
2. `internal/core/ids.go` and `internal/core/message.go`: the names and
   the one message type everything uses.
3. `internal/core/switching/machine.go`: the switch's states and what
   moves it from one to the next.
4. `internal/core/bank/bank.go` and `internal/core/bank/tables.go`: how a
   bank answers each request, and how it refuses one it has already seen.
5. `internal/sim/api.go`: the function `Run` starts a whole simulated run;
   follow one event from there. (To find where a name is defined, run
   `grep -rn "func Run(" internal/sim`.)
6. `internal/invariant/`: pick one check, for example conservation of
   money, and see what it looks at.
7. `web/src/engine/payment/`: how one payment's run becomes the frames,
   captions and cars the yard draws.

## 7. Three first changes

Make each change and check it. Then, before the next one, undo it from
the `switchyard` folder (not from `web`):

```sh
cd ~/switchyard        # or wherever you cloned it
git status             # lists what you changed
git checkout -- .      # puts back every file git already knew
git clean -n           # lists new files you made; check the list
git clean -f           # deletes those new files
```

### 7.1 Change a caption in the web app

The sentence under the yard for each step is written in
`web/src/engine/payment/captions.ts`.

1. Open that file in an editor and search for `the switch ends at`. You
   find the line that writes the last caption of every story, the one
   that starts with `Outcome:`. The text sits between backquotes
   (`` ` ``); the parts in `${...}` are filled in by the program.
2. Change only the words `ends at` to `finishes at`, and save.
3. Start the web app (`make wasm`, then `cd web && npm run dev`), open
   `http://localhost:5173`, and press **pause**, then **Go to end** (the button
   with an arrow and a bar, `>|`, beside the play button).
   The caption now reads `... the switch finishes at COMPLETED.`
4. In a second terminal, in the `web` folder, run the tests of this part
   of the app: `npx vitest run src/engine/payment`. One test now fails,
   `ends each bundled story on where its money is`, and prints the
   pattern it expected (written as a regular expression, with `^`, `$`
   and `[\d,.]+` standing for "start", "end" and "a number") beside the
   sentence it got. That is the test doing its
   job: it checks the captions you see. Undo the change (above) and run it
   again; it passes.

### 7.2 Switch on an injected bug and watch the checker catch it

```sh
go run -tags mutation ./cmd/switchyard-sim run --seed 2 --mutations M05
```

`-tags mutation` builds the simulator with the injected bugs available;
`--mutations M05` switches on bug M05 ("cancel without tombstone": a bank
forgets to keep its **tombstone**, the note that it cancelled a credit). The output ends with:

```text
VIOLATION I3 atomicity at ... (event 29876)
  Credit applied after the debit was voided: 100.96 INR created (I3)
```

followed by the **causal chain**: the events that led to the violation,
oldest first (headed `causal chain, root first:`), and a line
`reproduce: switchyard-sim run --seed 2 ...`. The very last line,
`exit status 1`, is `go run` saying the program reported a problem: the
violation, which is what you wanted. Run the same command without
`--mutations M05`: it ends with `no violation`. Without `-tags mutation`
the program refuses with `mutations are not compiled into this binary`.
Every bug and the invariant that catches it is listed in
[MUTATIONS.md](MUTATIONS.md); try another one, for example `M03`.

### 7.3 Add a new story to the Recorder

A **story** is a recorded run the Recorder can play without the
simulator. The five stories are listed in `testdata/seeds/stories.txt`
and recorded into `web/src/fixtures/`. This change adds a sixth: a clean
payment that goes the other way, from bank2 to bank1.

1. Look at the run first:

   ```sh
   go run ./cmd/switchyard-sim replay --seed 7 --profile calm --payments 1 --accounts 1 --banks 2 --fault-phase 1s | grep "Transition txn 1"
   ```

   The lines show bank2 reserving the money (`DEBIT_RESERVED`), bank1
   applying the credit (`CREDIT_APPLIED`) and the switch reaching
   `COMPLETED`.
2. Open `testdata/seeds/stories.txt` and add this line directly after the
   line that contains `story=recovery` (so before the `story=bug` line):

   ```text
   7 calm payments=1 accounts=1 banks=2 fault-phase=1s story=other-way txn=1 # 49 events: a payment from bank2 to bank1 with no fault
   ```

3. Record it. From the `web` folder: `npm run gen:fixtures` (a few
   seconds). It writes `web/src/fixtures/other-way.bin` and adds the story
   to `web/src/fixtures/stories.json`. If the web app is running, its page
   now goes blank, and the terminal running `npm run dev` prints
   `Error: stories.json: invalid entry other-way`: the app has a story it
   does not know yet. The next step fixes that.
4. Tell the web app about it, in `web/src/fixtures/catalog.ts`. Each
   place below already lists `"recovery"`; add the new story right after
   it:
   - in the line `export type StoryId = ...`, after `| "recovery"`, add
     `| "other-way"` (this is the list of names a story may have);
   - in `isStoryId`, after `v === "recovery" ||`, add
     `v === "other-way" ||`;
   - in the function `texts`, before the line `case "bug": {`, add:

     ```ts
         case "other-way":
           return {
             title: "A payment the other way",
             summary: `Txn ${e.focusTxn} moves money from bank2 to bank1, with no fault, and the PSP reports COMPLETED.`,
           };
     ```

   - in the function `storyUrl`, before `case "bug":`, add:

     ```ts
         case "other-way":
           return new URL("./other-way.bin", import.meta.url);
     ```

5. Start the web app (or reload the page). The story strip above the yard
   lists the stories in the order of `stories.txt`, so it now shows
   **5 A payment the other way**, and the caught bug moves to 6. Click the
   new story and step through it: this time bank2 is the payer bank.
6. Run `npx vitest run` in `web` (about a minute). One test fails: `has
   the five focused stories in order`, in `src/fixtures/recorded.test.ts`.
   It prints the list of story names it expected and the one it got.
   Open that file, add `"other-way"` after `"recovery"` in the list, and
   change `five` to `six` in the test's name. Run `npx vitest run` again:
   every test passes.

A story with faults (lost or repeated messages) can make the layout
tests in `src/engine/yard/stories.layout.test.ts` and
`src/engine/timeline/stories.layout.test.ts` fail. They check that every
car, arrow and note of every story is drawn with room to read it. That is
not a mistake on your side: it means the yard needs work before it can
show that run well.

## 8. Checking that a change is good

Before you share a change, run `make check` and read the last lines. The
rules every change follows are in [CONTRIBUTING.md](../CONTRIBUTING.md):
plain wording, small commits with messages such as
`fix(web): say why the switch reports COMPLETED`, and no failing test
switched off.

## 9. When something goes wrong

| What you see | Why | Fix |
|---|---|---|
| `go: command not found` | Go is not on your `PATH` | run `source ~/.bashrc`, or open a new terminal; check the `export PATH` line in section 4 |
| `go: downloading go1.27.5` then a pause | your Go is older or newer; it fetches the project's exact version once | wait; it happens only the first time |
| `npm: command not found` or `node: command not found` | Node.js is not installed or not loaded | run `nvm install 26` (Linux, WSL) or `brew install node` (macOS), then open a new terminal |
| `npm error engine Unsupported engine` | Node.js older than 24 | `nvm install 26` and `nvm use 26` |
| `make: golangci-lint: No such file or directory`, or a path under `.cache/switchyard/bin` not found | the checking tools are not installed | `make tools` |
| `web/node_modules is missing; run make web-install` | the web libraries are not installed | `make web-install` |
| `sim.wasm is not part of this build`, or the banner says the simulator failed | the browser simulator was not compiled | `make wasm`, then reload the page |
| `Port 5173 is in use` | another copy of the web app is running | stop it with `Ctrl+C` in its terminal; with `npm run dev`, or start it on another port (section 5). `make dev` needs 5173 free |
| `address already in use` for `:8080` | another server is running | stop the other server; `ss -ltnp` lists which program holds each port. Or set `SWITCHYARD_ADDR` (section 5) |
| the Sandbox page says `Waking ...` and never connects | the web app and the server do not agree on their addresses | stop everything and start `make dev` again with ports 5173 and 8080 free |
| `wait: -n: invalid option` (macOS) | the old bash 3.2 that ships with macOS | `brew install bash`, then open a new terminal |
| `mutations are not compiled into this binary` | `--mutations` without `-tags mutation` | add `-tags mutation` after `go run` |
| `make dev` stops with exit code 2 and a message about PostgreSQL | no PostgreSQL and no Docker found | `./scripts/install-local-postgres.sh` (Linux, WSL), `brew install postgresql@16` (macOS), or use `go run ./cmd/switchyard-server serve -dev` |
| `commit-msg: subject is N characters; the limit is 72` | your commit message's first line is too long | write a shorter first line |
| A test with `timeout` in its name fails while the computer is busy | timing tests are sensitive to a loaded machine | close other programs and run it again |
| Everything is slow under WSL | the code is under `/mnt/c` | clone it again inside your Linux home folder (`cd ~`) |

## 10. Glossary

| Word | Meaning |
|---|---|
| actor | one party that runs the protocol: the PSP, the switch, or a bank |
| atomicity | all of a step happens, or none of it |
| audit | a full check of the final state at the end of a run |
| car | in the yard, one message on its way |
| causal chain | the events that led to a violation, oldest first |
| clamp | in the yard, the mark at a bank for a tombstone: a late message about that payment stops there |
| commit | writing a change to storage so it survives a crash |
| conservation | the rule that the total amount of money never changes |
| crash | an actor stopping suddenly, possibly in the middle of a write |
| deadline | a timer: if no answer arrives by then, the actor does something else |
| determinism | the same seed always gives exactly the same run |
| double-entry | every posting takes from one account and adds to another |
| duplicate | the same message arriving more than once |
| event | one thing that happens in a run: a message sent or delivered, a state change, a crash |
| fault profile | a named mix of faults, such as `calm`, `lossy` or `crashy` |
| fault | something made to go wrong on purpose |
| hook | a small program git runs by itself, for example before a commit is saved |
| idempotency key | a label on a request so that sending it again does not pay again |
| injected bug, mutation | a deliberate mistake switched on by a name like `M05`, to test the checks |
| invariant | a rule that must always hold |
| JSON | a plain text format for data, `{ "name": value }` |
| ledger | a bank's book of postings |
| linter | a program that reads code and points out mistakes and style problems without running it |
| outbox | a list of messages an actor has decided to send, saved with its state, so a crash cannot lose them |
| PATH | the list of folders your terminal searches for a command you type |
| payee, payer | the one who receives the money, the one who pays it |
| points | the railway word for a junction where one track splits in two; in the yard, where the switch's payment goes to COMPLETED, FAILED or REVERSED |
| port | the number after the colon in an address such as `localhost:5173`, which tells programs on one computer apart |
| posting | one movement of money from one account to another |
| PSP | payment service provider, the customer's side |
| reorder | messages arriving in a different order than they were sent |
| replay | running a seed again to see the same run |
| sandbox | a private copy of accounts on the API server, with fake money |
| seed | the number that decides every random choice of a run |
| simulator | the program that runs every actor with a pretend network and clock |
| state | where a payment is, as one actor sees it, such as `DEBIT_RESERVED` |
| story | a recorded run the Recorder plays, one payment step by step |
| sudo | runs one command as the administrator of a Linux computer |
| swarm | the fault profile that mixes every kind of fault, the default of `make sim` |
| switch | the party in the middle that drives a payment between banks |
| terminal | the window where you type commands |
| tombstone | a note a bank keeps that a payment was cancelled, so a late message about it is refused; drawn as a clamp in the yard |
| trace | the recording of every event of a run |
| violation | an invariant found broken |
| WebAssembly (WASM) | a way to run the Go simulator inside a web browser |
| yard | the Recorder's railway-style picture of one payment |
