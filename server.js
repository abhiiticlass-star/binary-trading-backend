const express = require('express');
const cors = require('cors');
const axios = require('axios');

const app = express();
app.use(cors());
const PORT = process.env.PORT || 3000;

function calculateSR(closes, highs, lows) {
    let maxPrice = Math.max(...highs.slice(-20));
    let minPrice = Math.min(...lows.slice(-20));
    return { resistance: maxPrice, support: minPrice };
}

function analyzeCandlePatterns(open, high, low, close) {
    let body = Math.abs(close - open);
    let totalLength = high - low;
    let upperShadow = high - Math.max(open, close);
    let lowerShadow = Math.min(open, close) - low;
    let isBullish = close > open;

    if (lowerShadow > (body * 2) && upperShadow < (body * 0.5)) {
        return { pattern: "HAMMER (BOTTOM REJECTION) 🔨", bias: "CALL" };
    }
    if (upperShadow > (body * 2) && lowerShadow < (body * 0.5)) {
        return { pattern: "SHOOTING STAR (TOP REJECTION) ☄️", bias: "PUT" };
    }
    if (body > (totalLength * 0.85)) {
        return { pattern: isBullish ? "BULLISH MARUBOZU 🟩" : "BEARISH MARUBOZU 🟥", bias: isBullish ? "CALL" : "PUT" };
    }
    return { pattern: "STANDARD CANDLE", bias: "NEUTRAL" };
}

app.get('/api/signal', async (req, res) => {
    try {
        const { symbol, timeframe } = req.query;
        let binanceSymbol = symbol ? symbol.replace("FX:", "") + "T" : "EURUSDT";
        let interval = timeframe === "5" ? "5m" : "1m";

        const url = `https://api.binance.com/api/v3/klines?symbol=${binanceSymbol}&interval=${interval}&limit=50`;
        const response = await axios.get(url);
        const candles = response.data;

        const opens = candles.map(c => parseFloat(c[1]));
        const highs = candles.map(c => parseFloat(c[2]));
        const lows = candles.map(c => parseFloat(c[3]));
        const closes = candles.map(c => parseFloat(c[4]));
        
        const lastPrice = closes[closes.length - 1];
        const prevPrice = closes[closes.length - 2];
        const lastOpen = opens[opens.length - 1];
        const lastHigh = highs[highs.length - 1];
        const lastLow = lows[lows.length - 1];

        const sma10 = closes.slice(-10).reduce((a, b) => a + b, 0) / 10;
        const ema20 = closes.slice(-20).reduce((a, b) => a + b, 0) / 20;

        let gains = 0, losses = 0;
        for (let i = closes.length - 14; i < closes.length; i++) {
            let diff = closes[i] - closes[i - 1];
            if (diff > 0) gains += diff; else losses -= diff;
        }
        let rsi = losses === 0 ? 100 : 100 - (100 / (1 + (gains / losses)));

        const sr = calculateSR(closes, highs, lows);
        let breakoutStatus = "NO BREAKOUT";
        if (lastPrice > sr.resistance && prevPrice <= sr.resistance) breakoutStatus = "BULLISH BREAKOUT 📈";
        if (lastPrice < sr.support && prevPrice >= sr.support) breakoutStatus = "BEARISH BREAKOUT 📉";

        const candleAnalysis = analyzeCandlePatterns(lastOpen, lastHigh, lastLow, lastPrice);

        let callScore = 0;
        let putScore = 0;

        if (lastPrice > sma10 && lastPrice > ema20) callScore += 25; else putScore += 25;
        if (rsi > 53 && rsi < 70) callScore += 25; else if (rsi < 47 && rsi > 30) putScore += 25;
        if (breakoutStatus === "BULLISH BREAKOUT 📈" || lastPrice > (sr.resistance - (sr.resistance * 0.0002))) callScore += 25;
        if (breakoutStatus === "BEARISH BREAKOUT 📉" || lastPrice < (sr.support + (sr.support * 0.0002))) putScore += 25;
        if (candleAnalysis.bias === "CALL") callScore += 25; else if (candleAnalysis.bias === "PUT") putScore += 25;

        let signal = "AVOID NO TRADE ⚪";
        let callProb = callScore > 0 ? callScore : 50;
        let putProb = putScore > 0 ? putScore : 50;

        if (callScore >= 75) {
            signal = "CALL (HIGHER) 🟢";
        } else if (putScore >= 75) {
            signal = "PUT (LOWER) 🔴";
        }

        res.json({
            asset: binanceSymbol.replace("T", ""),
            lastPrice: lastPrice,
            signal: signal,
            callProb: callProb,
            putProb: putProb,
            rsi: Math.round(rsi),
            pattern: candleAnalysis.pattern,
            breakout: breakoutStatus,
            trend: lastPrice > sma10 ? "🟢 Bullish" : "🔴 Bearish"
        });

    } catch (error) {
        res.status(500).json({ error: "Market system sync error" });
    }
});

app.listen(PORT, () => console.log(`Server live on port ${PORT}`));
