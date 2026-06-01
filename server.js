const express = require('express');
const cors = require('cors');
const axios = require('axios');
const admin = require('firebase-admin');

const app = express();
app.use(cors());
const PORT = process.env.PORT || 3000;

// 🔥 Firebase Initialize (Aapka Database Connect Kiya)
// Agar aapke paas Firebase SDK json nahi hai, toh hum simple REST URL use karenge stability ke liye.
const FIREBASE_DB_URL = "https://abhialgo-cc339-default-rtdb.firebaseio.com/";

// Variables to keep track of current live state and history
let currentSignal = "AVOID NO TRADE ⚪";
let lastSignalTime = 0;
let callBarGlobal = 50;
let putBarGlobal = 50;
let lastAnalyzedClose = 0;
let activeTradeType = null; // Track if a CALL or PUT is running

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

// 🔄 MASTER ENGINE: Har 1 minute mein real market aur result check karega
async function runMasterEngine() {
    try {
        // EURUSDT Default Market Check (1m timeframe)
        const url = `https://api.binance.com/api/v3/klines?symbol=EURUSDT&interval=1m&limit=50`;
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

        // 🎯 1. REAL HISTORY CHECK (WIN OR LOSS VALIDATION)
        // Agar picchle minute koi CALL ya PUT signal active tha, toh check karo candle kya bani
        if (activeTradeType && lastAnalyzedClose !== lastPrice) {
            let isCandleGreen = lastPrice > lastOpen;
            let tradeResult = "LOSS";

            if (activeTradeType === "CALL" && isCandleGreen) tradeResult = "WIN";
            if (activeTradeType === "PUT" && !isCandleGreen) tradeResult = "WIN";

            // Live Time in IST
            let timeString = new Date().toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });

            const newHistoryNode = {
                time: timeString,
                type: activeTradeType,
                result: tradeResult
            };

            // Pehle Firebase se purani history fetch karo
            try {
                const histRes = await axios.get(`${FIREBASE_DB_URL}/tradeHistory.json`);
                let currentHistory = histRes.data || [];
                if (!Array.isArray(currentHistory)) currentHistory = [];
                
                currentHistory.unshift(newHistoryNode); // Top par add karo
                if (currentHistory.length > 10) currentHistory.pop(); // Max 10 rows

                // Firebase data sync update
                await axios.put(`${FIREBASE_DB_URL}/tradeHistory.json`, currentHistory);
                console.log(`History Updated: ${activeTradeType} -> ${tradeResult}`);
            } catch (err) { console.log("Firebase history sync error:", err.message); }

            activeTradeType = null; // Reset for next signal
        }

        // 📊 2. INDICATORS AND LIVE SIGNAL GENERATION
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

        let newSignal = "AVOID";
        callBarGlobal = callScore > 0 ? callScore : 50;
        putBarGlobal = putScore > 0 ? putScore : 50;

        if (callScore >= 75) {
            newSignal = "CALL";
            activeTradeType = "CALL";
        } else if (putScore >= 75) {
            newSignal = "PUT";
            activeTradeType = "PUT";
        }

        currentSignal = newSignal;
        lastAnalyzedClose = lastPrice;

        // 🚀 3. SYNC LIVE STATE TO FIREBASE
        await axios.put(`${FIREBASE_DB_URL}/liveData.json`, {
            status: "OPEN",
            signal: currentSignal,
            callBar: callBarGlobal,
            putBar: putBarGlobal,
            lastPrice: lastPrice,
            pattern: candleAnalysis.pattern,
            timestamp: Date.now()
        });

        console.log(`Live Signal Synced: ${currentSignal} (C:${callBarGlobal}% | P:${putBarGlobal}%)`);

    } catch (error) {
        console.error("Master Engine Loop Error: ", error.message);
    }
}

// Automatically execute every 60 seconds (1 minute clock match)
setInterval(runMasterEngine, 60000);
// Run once immediately on start
runMasterEngine();

// Keep old api route intact so render web service stays up properly
app.get('/api/signal', (req, res) => {
    res.json({ status: "Engine running live", currentSignal: currentSignal, callProb: callBarGlobal, putProb: putBarGlobal });
});

app.listen(PORT, () => console.log(`Master Sync Server live on port ${PORT}`));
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
