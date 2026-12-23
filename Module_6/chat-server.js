const express = require('express');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http);
const path = require('path');
const fs = require('fs');
const mime = require('mime');

// Create uploads directory if it doesn't exist
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir);
}

// Serve static files including uploads
app.use(express.static(__dirname));
app.use('/uploads', express.static('uploads'));

// Serve the client.html file
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'client.html'));
});

const port = 3456;
const rooms = {};
const users = {};

// new socket.io connection
io.on("connection", function (socket) {

    // server side messaging for debugging as well as broadcasting to all users
    socket.on('message_to_server', function (data) {

        console.log("message: " + data["message"]); // debugging by logging it into node.js console
        io.sockets.emit("message_to_client", { message: data["message"] });
    });

    // handles the room creation
    socket.on('create_room', function (data) {
        const roomName = data.roomName;
        const password = data.password; 
        const username = data.username;  

        // person has not entered a room name, stops them here
        if (!roomName) {
            socket.emit('room_exists', { message: 'PLease enter in a room name.' });
            return;
        }

        // if the room does not exist, create it but if the room exists, tell the user that they have to choose a different room name
        if (!rooms[roomName]) {
            //storing users in an array, banned users in an array, password and creator are initialized
            rooms[roomName] = { 
                users: [], 
                banned: [], 
                password: password || null,
                creator: username 
            };
            socket.emit('room_created', { message: 'Room has been created!' });
        } else {
            socket.emit('room_exists', { message: 'This room already exists. Please choose a different name.' });
        }
    });

    // user joining a room
    socket.on('join_room', function (data) {
        const roomName = data.roomName;
        const username = data.username;
        const password = data.password;

        // if the room does not exist, tell the user that the room does not exist
        if (!rooms[roomName]) {
            rooms[roomName] = { users: [], banned: [], password: password || null };
        }

        // checks if the user who wants to join the room is banned
        if (rooms[roomName].banned.includes(username)) {
            socket.emit('join_failed', { message: 'You are banned from this room.' });
            return;
        }

        // passoword verification
        if (rooms[roomName].password && rooms[roomName].password !== password) {
            socket.emit('join_failed', { message: 'Incorrect password.' });
            return;
        }

        //make sure duplicate usernames are not allowed in the same room
        if (rooms[roomName].users.includes(username)) {
            socket.emit('join_failed', { message: 'Username already taken in this room.' });
            return;
        }


        //actual joining the room
        rooms[roomName].users.push(username);
        users[socket.id] = { username: username, room: roomName };

        socket.join(roomName);
        socket.emit('join_success', { message: 'You have successfully joined room!' });
        io.to(roomName).emit('update_users', { users: rooms[roomName].users });
        io.to(roomName).emit('message_to_client', { username: 'System', message: `${username} has joined the room.` 
        }); //join notifcation
    });

    // handling for leaving a room
    socket.on('leave_room', function () {
        const user = users[socket.id];
        if (user) {
            const room = rooms[user.room];
            room.users = room.users.filter(u => u !== user.username);
            socket.leave(user.room);
            io.to(user.room).emit('update_users', { users: room.users });
            delete users[socket.id];
        }
    });

    // handling for sending a message
    socket.on('message_to_room', function (data) {
        const user = users[socket.id];
        if (user) {
            io.to(user.room).emit('message_to_client', { username: user.username, message: data.message });
        }
    });

    // handling a private message
    socket.on('private_message', function (data) {
        const user = users[socket.id];
        if (user) {
            const targetSocket = Object.keys(users).find(id => users[id].username === data.target && users[id].room === user.room);
            if (targetSocket) {
                io.to(targetSocket).emit('private_message', { username: user.username, message: data.message });
            }
        }
    });

    // handing for kicking a user
    socket.on('kick_user', function (data) {
        const user = users[socket.id];
        if (user && rooms[user.room]) {
            // when kicking a user, check if the user is the room creator
            if (rooms[user.room].creator !== user.username) {
                socket.emit('message_to_client', {
                    username: 'System',
                    message: 'You are not the room creator. The room creator is the only one that can kick users.'
                });
                return;
            }

            // does the user we want to kick exist in the room?
            if (!rooms[user.room].users.includes(data.target)) {
                socket.emit('message_to_client', {
                    username: 'System',
                    message: `User "${data.target}" is not in this room.`
                });
                return;
            }

            const targetSocket = Object.keys(users).find(id => users[id].username === data.target && users[id].room === user.room);
            if (targetSocket) {
                io.to(targetSocket).emit('kicked', { message: 'You have been kicked from the room.' });
                const targetSocketObj = io.sockets.sockets.get(targetSocket);
                if (targetSocketObj) {
                    targetSocketObj.leave(user.room);
                    rooms[user.room].users = rooms[user.room].users.filter(u => u !== data.target);
                    io.to(user.room).emit('update_users', { users: rooms[user.room].users });
                    io.to(user.room).emit('message_to_client', { // notify someone has been kicked
                        username: 'System', 
                        message: `${data.target} has been kicked from the room.` 
                    });
                }
            }
        }
    });

    // handling for banner a user
    socket.on('ban_user', function (data) {
        const user = users[socket.id];
        if (user && rooms[user.room]) {
            // similar logic to kicking a user
            if (rooms[user.room].creator !== user.username) {
                socket.emit('message_to_client', {
                    username: 'System',
                    message: 'You are not the room creator. The room creator is the only one that can ban users.'
                });
                return;
            }

            if (!rooms[user.room].users.includes(data.target)) {
                socket.emit('message_to_client', {
                    username: 'System',
                    message: `User "${data.target}" is not in this room.`
                });
                return;
            }

            rooms[user.room].banned.push(data.target);
            const targetSocket = Object.keys(users).find(id => users[id].username === data.target && users[id].room === user.room);
            if (targetSocket) {
                io.to(targetSocket).emit('banned', { message: 'You have been banned from the room.' });
                const targetSocketObj = io.sockets.sockets.get(targetSocket);
                if (targetSocketObj) {
                    targetSocketObj.leave(user.room);
                    rooms[user.room].users = rooms[user.room].users.filter(u => u !== data.target);
                    io.to(user.room).emit('update_users', { users: rooms[user.room].users });
                    io.to(user.room).emit('message_to_client', { 
                        username: 'System', 
                        message: `${data.target} has been banned from the room.` 
                    });
                }
            }
        }
    });

    // handling for file uploads
    socket.on('upload_file', function(data) {
        const user = users[socket.id];
        if (!user) return;

        const fileData = data.file;
        const fileName = data.fileName;
        const fileType = data.fileType;
        
        // Create unique filename
        const uniqueFileName = Date.now() + '-' + fileName;
        const filePath = path.join(uploadDir, uniqueFileName);

        // Save file
        const buffer = Buffer.from(fileData.split(',')[1], 'base64');
        fs.writeFile(filePath, buffer, function(err) {
            if (err) {
                socket.emit('upload_error', { message: 'Failed to upload file.' });
                return;
            }

            // Notify room about new file
            io.to(user.room).emit('message_to_client', {
                username: 'System',
                message: `${user.username} shared a file: <a href="/uploads/${uniqueFileName}" target="_blank">${fileName}</a>`
            });
        });
    });

    // handles typing and stop typing events
    socket.on('typing', function() {
        const user = users[socket.id];
        if (user) {
            socket.to(user.room).emit('user_typing', { username: user.username });
        }
    });

    socket.on('stop_typing', function() {
        const user = users[socket.id];
        if (user) {
            socket.to(user.room).emit('user_stop_typing', { username: user.username });
        }
    });

    // handing user disconncetion
    socket.on('disconnect', function () {
        const user = users[socket.id];
        if (user) {
            const room = rooms[user.room];
            room.users = room.users.filter(u => u !== user.username); //removes the user from the room
            io.to(user.room).emit('update_users', { users: room.users });
            io.to(user.room).emit('message_to_client', { username: 'System', message: `${user.username} has left the room.` }); //notifying the room that the user has left
            delete users[socket.id]; //delete their socket.id from the users object
        }
    });
});

http.listen(3456, () => {
    console.log(`Server started running on port 3456`);
});