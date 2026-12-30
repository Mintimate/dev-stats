package main

import (
	"log"
	"net"
	"os"

	"dev-stats/cloud-functions/internal/handler"
	"github.com/gin-gonic/gin"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "9000"
	}

	if os.Getenv("NODE_ENV") == "production" {
		gin.SetMode(gin.ReleaseMode)
	}

	r := gin.New()
	r.Use(gin.Recovery())

	// Route all requests to our standard http handler
	r.Any("/*any", gin.WrapF(handler.Handler))

	// Makers needs the default wildcard bind. The container's Node proxy
	// starts this process with API_BIND_HOST=127.0.0.1.
	addr := net.JoinHostPort(os.Getenv("API_BIND_HOST"), port)
	log.Printf("Server listening on %s", addr)
	if err := r.Run(addr); err != nil {
		log.Fatalf("Server failed to start: %v", err)
	}
}
