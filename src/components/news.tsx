import { useState } from 'react';

const NEWS_UPDATES = [
    {
        date: "Dec 31",
        title: "Ghost Duels + Sound",
        text: "Nobody online? Draw today's word against someone's recorded drawing, then send the link so friends can vote or take you on. Also the game finally has sound!"
    },
    {
        date: "Dec 31",
        title: "New Look + Safer Rounds",
        text: "New home page and a colour palette. Refreshing mid round keeps your seat now, and wrong room codes actually tell you they're wrong"
    },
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

const RECENT = 2;

export function News() {
    const [all, setAll] = useState(false);
    return (
        <section className="news" aria-labelledby="news-title">
            <h3 id="news-title">What’s new</h3>
            <ul>
                {(all ? NEWS_UPDATES : NEWS_UPDATES.slice(0, RECENT)).map(item => (
                    <li key={item.title}><time>{item.date}</time><strong>{item.title}</strong>{item.text}</li>
                ))}
            </ul>
            <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : 'Show older'}</button>
        </section>
    );
}
