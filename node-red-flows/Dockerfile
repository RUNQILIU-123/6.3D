FROM nodered/node-red:3.1.0

# Switch to root user to install additional packages
USER root

# Install additional Node-RED nodes
RUN npm install node-red-dashboard node-red-contrib-websocket

# Switch back to node-red user
USER node-red

# Copy custom flows
COPY flow-config.json /data/flows.json

# Expose port
EXPOSE 1880
