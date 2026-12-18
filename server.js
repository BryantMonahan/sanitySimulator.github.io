const express = require('express')
const app = express()
app.set('view engine', 'ejs')
app.use(express.static('public'))
require('dotenv').config();
const fs = require('fs')
const { Buffer } = require('buffer')
const XLSX = require('xlsx')
const cron = require('node-cron')
const path = require('path');



async function getHomeAff() {
    try {
        let response = await fetch('https://www.atlantafed.org/-/media/Project/Atlanta/FRBA/Documents/research-and-data/data/hoam/HOAM_US_Affordability_Index.xlsx')
        if (!response.ok) throw new Error('Something went wrong fetching the Atlanta Fed Data')
        const arrayBuffer = await response.arrayBuffer()
        const buffer = Buffer.from(arrayBuffer)
        fs.writeFileSync('./buffer.xlsx', buffer)
        const pages = XLSX.readFile('./buffer.xlsx')
        const pageName = pages.SheetNames[0]
        const page = pages.Sheets[pageName]
        const csv = XLSX.utils.sheet_to_csv(page)
        fs.writeFileSync('./public/JSON_Data/HOAM_US_Affordability_Index.csv', csv)
    } catch (err) {
        console.log('Error: ', err.message)
    }
}

async function getStLouisApiData(series_id, path) {
    try {
        let apiURL = `https://api.stlouisfed.org/fred/series/observations?series_id=${series_id}&api_key=${process.env.ST_LOUIS_KEY}&file_type=json`
        let response = await fetch(apiURL)
        if (!response.ok) throw new Error(`Something went wrong trying to get: ${series_id}`)
        let data = await response.json()
        fs.writeFileSync(path, JSON.stringify(data))
    } catch (err) {
        console.log('Ran into error', err.message)
    }
}

// Annual S&P 500 total returns (dividends included), 1928 to last full year.
// Source: Aswath Damodaran (NYU Stern), updated each January.
// Writes [{ year: 2025, totalReturn: "17.72" }, ...] newest first.
async function getSP500AnnualReturns() {
    try {
        const response = await fetch('https://pages.stern.nyu.edu/~adamodar/pc/datasets/histretSP.xls')
        if (!response.ok) throw new Error(`Damodaran returned ${response.status}`)
        const workbook = XLSX.read(Buffer.from(await response.arrayBuffer()), { type: 'buffer' })
        const sheet = workbook.Sheets['Returns by year']
        if (!sheet) throw new Error('"Returns by year" sheet not found')
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true })

        // find the header row and column by name rather than position, in case columns shift
        const headerIndex = rows.findIndex(row => row[0] === 'Year')
        const returnCol = rows[headerIndex]?.findIndex(cell => typeof cell === 'string' && cell.startsWith('S&P 500'))
        if (headerIndex === -1 || returnCol === -1) throw new Error('S&P 500 return column not found')

        const data = rows.slice(headerIndex + 1)
            .filter(row => Number.isInteger(row[0]) && row[0] > 1900 && typeof row[returnCol] === 'number')
            .map(row => ({ year: row[0], totalReturn: (row[returnCol] * 100).toFixed(2) }))
            .reverse()
        if (data.length < 50) throw new Error(`only parsed ${data.length} years`)
        fs.writeFileSync('./public/JSON_Data/SP500.json', JSON.stringify(data))
    } catch (err) {
        console.log('Error fetching annual S&P500 returns (Damodaran):', err.cause?.code || err.message)
    }
}

// Monthly S&P 500 index level, Dec 1927 to now: the average of each month's daily closes,
// plus the latest close as the newest entry. Source: Yahoo Finance daily ^GSPC.
// (interval=1mo only goes back to 1985, so monthly averages are built from daily data.)
// Writes [{ date, value }, ...] newest first.
async function getSP500Monthly() {
    try {
        const now = Math.floor(Date.now() / 1000)
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?interval=1d&period1=-1400000000&period2=${now}`
        const response = await fetch(url)
        if (!response.ok) throw new Error(`Yahoo returned ${response.status}`)
        const result = (await response.json()).chart?.result?.[0]
        const timestamps = result?.timestamp
        const closes = result?.indicators?.quote?.[0]?.close
        if (!timestamps || !closes) throw new Error('unexpected response shape')

        const months = new Map() // 'YYYY-M' -> { year, month, sum, count }
        let latest
        timestamps.forEach((ts, i) => {
            const close = closes[i]
            if (close == null) return
            const d = new Date(ts * 1000)
            const year = d.getUTCFullYear(), month = d.getUTCMonth()
            const key = `${year}-${month}`
            if (!months.has(key)) months.set(key, { year, month, sum: 0, count: 0 })
            months.get(key).sum += close
            months.get(key).count++
            latest = { date: new Date(year, month, d.getUTCDate()), value: Number(close.toFixed(2)) }
        })

        const monthly = [...months.values()]
            .map(m => ({ date: new Date(m.year, m.month, 1), value: Number((m.sum / m.count).toFixed(2)) }))
            .reverse()
        if (monthly.length < 1000) throw new Error(`only parsed ${monthly.length} months`)
        fs.writeFileSync('./public/JSON_Data/SP500Monthly.json', JSON.stringify([latest, ...monthly]))
    } catch (err) {
        console.log('Error fetching monthly S&P500 data (Yahoo):', err.cause?.code || err.message)
    }
}

function refreshFiles() {
    getHomeAff()
    getStLouisApiData('MSPNHSUS', './public/JSON_Data/homeSalePrice.json')
    getStLouisApiData('FPCPITOTLZGUSA', './public/JSON_Data/inflation.json')
    getStLouisApiData('MEHOINUSA646N', './public/JSON_Data/medianIncome.json')
    getStLouisApiData('RIFLPBCIANM60NM', './public/JSON_Data/autoRates.json')
    getStLouisApiData('TERMCBCCALLNS', './public/JSON_Data/creditCardRates.json')
    getStLouisApiData('MORTGAGE30US', './public/JSON_Data/mortgageRates.json')
    getSP500AnnualReturns()
    getSP500Monthly()
    console.log('Data updated')
}

refreshFiles()

// runs at midnight once a day
cron.schedule('0 0 * * *', async (ctx) => {
    console.log(`Task started at ${ctx.triggeredAt.toISOString()}`);
    console.log(`Scheduled for: ${ctx.dateLocalIso}`);
    refreshFiles()
});
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }))
app.listen(8080, () => {
    console.log('app has started')
})


