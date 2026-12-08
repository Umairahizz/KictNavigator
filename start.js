// Restore saved admin data (if MongoDB is configured), then start the server.
require("./persist").init().then(() => require("./server"));
