import { useEffect } from "react"
import { BrowserRouter, Navigate, Routes, Route } from "react-router-dom"
import Home from "./pages/Home"
import CreateLobby from "./pages/CreateLobby"
import JoinLobby from "./pages/JoinLobby"
import Game from "./pages/Game"
import Judge, { SharedDuel } from "./pages/Judge"
import Solo from "./pages/Solo"
import { trackSession } from "./utils/siteStats"

export default function App() {
  useEffect(trackSession, [])

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home />}/>
        <Route path="/create" element={<CreateLobby />}/>
        <Route path="/join" element={<JoinLobby />}/>
        <Route path="/game" element={<Game />}/>
        <Route path="/game/:roomId" element={<Game />}/>
        <Route path="/solo" element={<Solo />}/>
        <Route path="/solo/:slug" element={<Solo />}/>
        <Route path="/judge" element={<Judge />}/>
        <Route path="/d/:duelId" element={<SharedDuel />}/>
        <Route path="*" element={<Navigate to="/" replace />}/>
      </Routes>
    </BrowserRouter>
  )
}
