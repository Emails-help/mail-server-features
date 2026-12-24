# Mail server features

What the IMAP, POP3 and SMTP servers of each email provider say they support, checked every day. Does this provider take OAuth? How large can a message be? Does it have IMAP IDLE for push?

- The data: [data/features.json](data/features.json) (CC BY 4.0)
- As a page: [emails.help/mail-server-features](https://emails.help/mail-server-features)

## How it works

Once a day, a script connects to each server in the [Emails.help settings dataset](https://emails.help/email-settings-dataset), asks for its capability list and disconnects. It makes one connection per server, never signs in, and introduces itself to SMTP servers as `features.emails.help`.

- **"Not announced" is not "not supported".** Many servers announce more after sign-in. This script only sees what they announce before it. Sign-in methods are the exception: a client needs those before it signs in.
- **Changes need two checks.** Large providers answer from many machines that do not always agree, so a change counts when two checks in a row show it. `changes` lists them, newest first.
- **A failed check keeps the last answer.** `checked` is the day of the last answer and `last_try` says what went wrong.

The commit history is the record: every day's file stays here.

## Run it

```
node src/run.js
```

Needs Node.js 20 or later and a network that allows ports 465, 587, 993 and 995. No dependencies.

## Something wrong?

Open an issue with the server name. If you run one of these servers and don't want the check, tell us at contact@emails.help and we'll take it off the list.

Code: MIT. Made by [Emails.help](https://emails.help).
