import { Router } from "express";
import { getLeaderboardHandler, getLeaderboardRankHandler } from "../controllers/bet.controller";
import { cacheControl } from "../middleware/cacheControl.middleware";

const router = Router();

// GET /api/leaderboard?period=7d|30d|all — ranked bettors by realised profit (#1249, #1382)
router.get("/", cacheControl({ maxAge: 30, staleWhileRevalidate: 60 }), getLeaderboardHandler);

// GET /api/leaderboard/rank/:address?period=7d|30d|all — one wallet's standing (F-197)
router.get("/rank/:address", getLeaderboardRankHandler);

export default router;
