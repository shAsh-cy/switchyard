// This file stops the Go tool from treating web/ (including node_modules)
// as part of the Switchyard module. web/ contains no Go code.
module switchyard.invalid/web

go 1.24
