module example.com/app

go 1.26

require example.com/single v1.0.0

require (
	example.com/direct v1.2.3
	example.com/indirect v0.1.0 // indirect
)
