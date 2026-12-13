#!/bin/sh
# Stamp a build id into the prototype pages so browsers load fresh modules after each deploy.
b=$(date +%s)
sed -i -E "s/(v=)(__BUILD__|[0-9]{10})/\1$b/g; s/(BUILD = ')(__BUILD__|[0-9]{10})/\1$b/g" proto/three/index.html proto/cesium/index.html proto/three/main.js proto/cesium/main.js
echo "$b"
