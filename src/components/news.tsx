const NEWS_UPDATES = [
    {
        date: "Dec 27",
        title: "Ranked + Leaderboard (v1.1.0!)",
        text: "Public matches have Elo ratings now! Everyone starts at 1000, play 3 rated rounds to get on the leaderboard. Private rooms don't count, so go crazy :D"
    },
    {
        date: "Dec 27",
        title: "Landing Page + Invite Previews",
        text: "Made a scroll page that shows how a round works, and invite links have a preview when you share them! Also fixed How to Play, judges vote, they don't guess lol"
    },
    {
        date: "Sep 13",
        title: "v1 Merged!",
        text: "AI judging + deployment are all in! Updated a bunch of dependencies for security too"
    },
    {
        date: "Sep 12",
        title: "Multi-Round Scoring + More Prompts",
        text: "Scores carry over between rounds and artists rotate so everyone gets a turn to draw! Went from 8 prompts to 20, with no back to back repeats"
    },
    {
        date: "Sep 12",
        title: "Lobbies Fixed Up",
        text: "Lobbies are actually ready to play now! Shorter room codes for matchmaking, better reconnecting, and the colours match everywhere"
    },
    {
        date: "Sep 5",
        title: "Playable Rounds + Mobile",
        text: "Full drawing rounds work now, and you can play on your phone! If you refresh or disconnect you can hop back in too"
    },
    {
        date: "Aug 16",
        title: "Live Votes + Deployment Setup",
        text: "Votes show up live for the whole room instead of only at the end! Frontend + backend run together as one app now"
    },
    {
        date: "Aug 15",
        title: "AI Feedback",
        text: "The AI judge (Gemini Flash) gives feedback on both canvases now!"
    },
    {
        date: "Aug 14",
        title: "AI Judge + Vote Fix",
        text: "Added an AI judge, its score counts as a vote! Also judges can't refresh the page to vote twice anymore >:)"
    },
    {
        date: "Jul 26",
        title: "Rate Limiting + Validation/Sanitization",
        text: "Made our website safer to use! Will double check all routes + safeguards too before release :)"
    },
    {
        date: "Jul 25",
        title: "Judging",
        text: "Auto-join now routes to the correct servers! The database keeps track of stats :*)"
    },
    {
        date: "Jul 19",
        title: "Database",
        text: "The cards on the home screen, styling and stats menu have been restyled/updated to work properly again"
    },
    {
        date: "Jul 14",
        title: "Homepage Polish",
        text: "The cards on the home screen, styling and stats menu have been readded/updated to work!"
    },
    {
        date: "Jul 7",
        title: "Revamp + Animations + Assets",
        text: "Adjusted the look and styling for consistency!"
    },
    {
        date: "Jun 19",
        title: "Eraser Tool",
        text: "Fixed bugs + functionality with states, made eraser tool work."
    },
    {
        date: "Jun 5",
        title: "Revamp + Clearing + State/History Functionality (Undo, Redo, etc)",
        text: "Made some adjustments so the game was gamer friendly and playable!"
    },
    {
        date: "May 24",
        title: "Canvas Refs + Research Done",
        text: "Colour changing, sides, brush strokes on canvasses, etc."
    },
    {
        date: "May 11",
        title: "Init",
        text: "First time making drawOff (incomplete idea, just a 1v1 game though)."
    }
]

export function News() {
    return (
        <>
            <style>
                {`
                    .news-scroll {
                        scrollbar-width: thin;
                        scrollbar-color: #6d5bd0 #222748;
                    }

                    .news-scroll::-webkit-scrollbar {
                        width: 8px;
                    }

                    .news-scroll::-webkit-scrollbar-track {
                        background: #222748;
                        border-radius: 999px;
                    }

                    .news-scroll::-webkit-scrollbar-thumb {
                        background: #6d5bd0;
                        border-radius: 999px;
                        border: 1px solid #222748;
                    }

                    .news-scroll::-webkit-scrollbar-thumb:hover {
                        background: #7b6cdf;
                    }
                `}
            </style>

            <div className="mx-5 w-48 h-40 rounded-lg border border-[#4b5688] bg-[#222748] text-left text-white">
                <div className="news-scroll h-[calc(100%-1.5rem)] overflow-y-auto">
                    <h4 className="text-center my-2 text-sm font-bold">News</h4>
                    <div className="mt-1 space-y-2">
                        {NEWS_UPDATES.map((item, index) => (
                            <div key={index} className="rounded border border-white/10 bg-black/10 p-2">
                                <div className="text-[10px] uppercase tracking-wide text-gray-300"> 
                                    {item.date}
                                </div>
                                <div className="text-xs font-semibold">{item.title}</div>
                                <p className="mt-1 text-[11px] leading-4 text-gray-200">
                                    {item.text}
                                </p>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </>
    )
}
