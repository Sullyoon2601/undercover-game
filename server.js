const express = require('express');
const http = require('http');
const { Server } = require("socket.io");
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static(path.join(__dirname, 'public')));

// DATA KATA
const words = [
    ["Nasi Goreng", "Mie Goreng"], ["Kucing", "Anjing"], ["Youtube", "TikTok"],
    ["Gunung", "Pantai"], ["Dokter", "Perawat"], ["Kopi", "Teh"], 
    ["Emas", "Perak"], ["Apple", "Samsung"], ["Gitar", "Bass"], ["Pizza", "Burger"]
];

// STATE MANAGEMENT
const rooms = {};

io.on('connection', (socket) => {
    
    // JOIN ROOM
    socket.on('joinRoom', ({ roomCode, username, avatar }) => {
        socket.join(roomCode);
        
        if (!rooms[roomCode]) {
            rooms[roomCode] = {
                players: [],
                gameState: 'lobby',
                hostId: socket.id,
                civWord: '', undWord: '',
                settings: { total: 6, und: 2, wht: 0 } // Default
            };
        }
        
        const room = rooms[roomCode];
        
        // Reconnect logic or New Player
        let player = room.players.find(p => p.username === username);
        if (!player) {
            player = {
                id: socket.id,
                username, avatar,
                score: 0,
                role: null, word: null, isDead: false
            };
            room.players.push(player);
        } else {
            player.id = socket.id; // Update socket id jika reconnect
        }

        io.to(roomCode).emit('updateLobby', { 
            players: room.players, 
            settings: room.settings,
            hostId: room.hostId
        });
    });

    // UPDATE SETTINGS (Only Host)
    socket.on('updateSettings', ({ roomCode, settings }) => {
        if (rooms[roomCode]) {
            rooms[roomCode].settings = settings;
            // Broadcast ke semua player di room agar slider mereka bergerak
            socket.to(roomCode).emit('syncSettings', settings);
        }
    });

    // START GAME
    socket.on('startGame', ({ roomCode }) => {
        const room = rooms[roomCode];
        if (!room) return;

        const { total, und, wht } = room.settings;
        
        // Setup Kata
        const pair = words[Math.floor(Math.random() * words.length)];
        const flip = Math.random() < 0.5;
        room.civWord = flip ? pair[0] : pair[1];
        room.undWord = flip ? pair[1] : pair[0];

        // Setup Roles
        let roles = [];
        for(let i=0; i<und; i++) roles.push('undercover');
        for(let i=0; i<wht; i++) roles.push('mr_white');
        while(roles.length < total) roles.push('civilian');
        roles.sort(() => Math.random() - 0.5);

        // Assign ke Player (Reset status mati)
        // Kita potong list player sesuai jumlah "Total" setting (jika ada yg spectator)
        // Atau asumsikan jumlah player di lobby == settings total. 
        // Untuk aman, kita ambil N player pertama.
        
        room.players.forEach((p, i) => {
            if (i < total) {
                p.role = roles[i];
                p.word = p.role === 'civilian' ? room.civWord : (p.role === 'undercover' ? room.undWord : null);
                p.isDead = false;
            } else {
                p.role = 'spectator'; // Kelebihan pemain
            }
        });

        room.gameState = 'playing';
        io.to(roomCode).emit('gameStarted', { players: room.players });
    });

    // ELIMINATE / VOTE
    socket.on('votePlayer', ({ roomCode, targetId }) => {
        const room = rooms[roomCode];
        if(!room) return;

        const target = room.players.find(p => p.id === targetId);
        if(!target) return;

        // Cek Mr. White
        if (target.role === 'mr_white') {
            io.to(roomCode).emit('mrWhiteCaught', { targetId });
        } else {
            target.isDead = true;
            io.to(roomCode).emit('updateGameList', room.players);
            checkWin(roomCode);
        }
    });

    // MR WHITE GUESS
    socket.on('mrWhiteGuess', ({ roomCode, guess, playerId }) => {
        const room = rooms[roomCode];
        if(!room) return;

        const targetWord = room.civWord.toLowerCase();
        const userGuess = guess.toLowerCase().trim();
        const player = room.players.find(p => p.id === playerId);

        if (userGuess === targetWord) {
            distributePoints(room, 'mr_white', playerId);
            finishGame(roomCode, 'Mr. White');
        } else {
            io.to(roomCode).emit('wrongGuess', { correctWord: room.civWord });
            if(player) player.isDead = true;
            checkWin(roomCode);
        }
    });

    // RESET
    socket.on('resetGame', ({ roomCode }) => {
        const room = rooms[roomCode];
        if(room) {
            room.gameState = 'lobby';
            io.to(roomCode).emit('backToLobby', room.players); // Kirim skor terbaru
        }
    });

    // HELPERS
    function checkWin(roomCode) {
        const room = rooms[roomCode];
        const activePlayers = room.players.filter(p => p.role !== 'spectator');
        const aliveCiv = activePlayers.filter(p => p.role === 'civilian' && !p.isDead).length;
        const aliveBad = activePlayers.filter(p => (p.role === 'undercover' || p.role === 'mr_white') && !p.isDead).length;

        if (aliveBad >= aliveCiv) {
            distributePoints(room, 'impostors');
            finishGame(roomCode, 'Impostors');
        } else if (aliveBad === 0) {
            distributePoints(room, 'civilians');
            finishGame(roomCode, 'Civilians');
        } else {
            // Update list karena ada yg mati
            io.to(roomCode).emit('updateGameList', room.players);
        }
    }

    function distributePoints(room, winner, specificId = null) {
        const totalP = room.players.filter(p => p.role !== 'spectator').length;

        room.players.forEach(p => {
            let pts = 0;
            if (winner === 'mr_white' && p.id === specificId) pts = 15;
            else if (winner === 'impostors') {
                if (p.role === 'undercover') pts = 10;
                else if (p.role === 'mr_white' && !p.isDead) pts = 6;
            }
            else if (winner === 'civilians' && p.role === 'civilian') {
                if (totalP === 4) pts = 20; // Hard mode bonus
                else pts = 2;
            }
            p.score += pts;
        });
    }

    function finishGame(roomCode, winner) {
        const room = rooms[roomCode];
        io.to(roomCode).emit('gameEnded', {
            winner,
            players: room.players,
            civWord: room.civWord,
            undWord: room.undWord
        });
    }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));