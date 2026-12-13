#!/bin/sh
# Stamp a build id into the 3D pages so browsers load fresh modules after each deploy.
b=$(date +%s)
sed -i -E "s/(v=)(__BUILD__|[0-9]{10})/\1$b/g; s/(BUILD = ')(__BUILD__|[0-9]{10})/\1$b/g" proto/three/index.html proto/cesium/index.html proto/three/main.js proto/cesium/main.js v2/index.html v2/*.js
echo "$b"
