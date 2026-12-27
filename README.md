# ProfilerX

A single offline web page that profiles CSV, txt and Excel source files and produces an Excel profiling deliverable.

Open `ProfilerX.html` in Edge or Chrome, add your files, press **Profile files**, then **Download Excel**. That one file is all you need on another computer. The page blocks its own network access, so files stay on the computer.

## The deliverable

- **Summary**: one row per file or sheet, with row, column and duplicate counts and likely key columns
- **Column profile**: type, nulls, blanks, distinct values, min and max, lengths, top 5 values and samples, with space for a business description and comments
- **Issues**: each problem found and the number of rows affected

## How the counts work

| Term | Meaning |
| --- | --- |
| Null | Empty cells, and the text `NULL` or `\N` |
| Blank | Only spaces, or an empty pair of quotes |
| Distinct | Leaves out nulls and blanks. `Pune` and `pune` count as two values |
| Data type | The type at least 90% of values fit, leaving out placeholders such as `N/A` |

## Limits

- Fixed-width txt files are not split into columns.
- Password-protected workbooks must be saved without the password first.
- Key columns are tested one at a time, not in combination.

## Development

Edit the files in `src/`, then run `node build.js` to rebuild `ProfilerX.html`.

To check the numbers against pandas, using made-up data (needs Node, Python, pandas and openpyxl):

```
cd test
python make.py
node check.js
python compare.py
```

`samples/` holds made-up files and the Excel made from them. Never commit client data.

Built with SheetJS (Apache 2.0), ExcelJS (MIT) and the Inter fonts (OFL 1.1). Their licences are in `licenses/`.
