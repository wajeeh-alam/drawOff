const wordList = ["Bunny", "Sunflower", "Lavender Roses", "Glasses", "Sudoku",
    "Birthday Cake", "Bear", "Bird", "Sunset and Mountain Landscape", "Galaxy", "Cutie", "Tung Tung Tung Sahur", "Tuff signature"
];

function chooseRandomWord(words: string[]): string {
  const randomNumber = Math.floor(Math.random() * words.length)
  return words[randomNumber];
}

const TUTORIAL = [
    {
        title: "HOW TO PLAY",
        description: "DrawOff is a multiplayer drawing game where you VERSE other players in real-time and compete to earn the votes of others."
    },
    {
        title: "1. Join A Lobby",
        description: "Hit 'Play' to join a match or make your own lobby and share the code to invite your friends directly!"
    },
    {
        title: "2. Compete",
        description: "Both artists get the same word and 60 seconds. Use your mouse or touch-screen to draw it better than your opponent."
    },
    {
        title: "3. Vote",
        description: "Judging? Pick the better drawing before the 15 seconds run out. No judges? The AI picks the winner."
    },
    {
        title: "4. Climb The Leaderboard",
        description: "The player with the highest score at the end of all rounds wins! Judges pick the best drawing :)"
    }
]

export default wordList;
export { TUTORIAL };
export { chooseRandomWord };
