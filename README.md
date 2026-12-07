# Minesweeper

> Clear the field without touching a mine, using the numbers to work out where they are.

![Minesweeper screenshot](screenshot.webp)

**Play it live:** <https://devinleetech.com/games/minesweeper/index.html>  
Part of my [browser games collection](https://devinleetech.com/games.html) · Category: Puzzle and logic · Build level: Intermediate

## How to play

- **Click or tap** to dig. **Right-click** (or **long-press** on a touch screen) to flag a mine.
- A number shows how many of the 8 neighbouring squares hold mines.
- Tap a number when you have flagged enough neighbours to dig around it all at once (called a *chord*).
- Keyboard: arrows move, Space digs, **F** flags, **R** restarts.

| Level | Board | Mines |
|---|---|---|
| Easy | 9 x 9 | 10 |
| Medium | 16 x 16 | 40 |
| Hard | 30 x 16 | 99 |

## Features

- Three difficulty levels with a timer
- Your first click is always safe
- Opening a blank square automatically opens its neighbours (flood fill)
- Flags, chording, long-press for phones, full keyboard support
- Best time per level, plus games played, wins and win streak

## What I built and what it shows

- Stored the board in flat arrays (`mine[]`, `adj[]`, `open[]`, `flag[]`) so the rules are simple index maths.
- Placed the mines after the first click so you can never lose on move one.
- Wrote the flood fill and chord logic and made touch long-press work alongside normal taps.

## Tech

The board is built from normal HTML elements and styled with CSS, so it stays sharp at any size. The sounds are generated with the Web Audio API, so there are no audio files to download. It is a static site: no server, no build step and no external libraries, so it runs from any static host (I use GitHub and Cloudflare Pages).

## Files

```text
index.html  Page layout
style.css   All styling
script.js   Board, mine placement, digging, flagging, timer and scores
```

## Run it on your own computer

Open `index.html` in a browser. Nothing else is needed. (Optional: run `python3 -m http.server 8000` in this folder and open <http://localhost:8000/index.html>.)

## Customising

`LEVELS` (rows, columns, mines) and `LONG_PRESS` (milliseconds) at the top of `script.js`. Each file starts with comments explaining how it is organised.

## Saved data

Chosen level, sound setting and the scoreboard (best times, wins, streak), in `localStorage`. If the browser blocks storage (for example in private mode) the game still works, it just won't remember anything.

## Notes

- The **Back to Games** link in `index.html` points to `../../games.html`, the Games page of my website. If you run this folder on its own, change or remove that link.
- Works with mouse, touch and keyboard where the game allows it, on both phones and desktops.
