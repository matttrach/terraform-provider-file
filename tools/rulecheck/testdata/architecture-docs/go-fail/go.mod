module example.com/app

go 1.26

require example.com/single v1.0.0 // want: architecture-docs

require (
	example.com/direct v1.2.3 // want: architecture-docs
	example.com/documented v1.0.0
	example.com/indirect v0.1.0 // indirect
)
