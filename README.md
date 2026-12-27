# Meow City

A New York City simulation built with [three.js](https://threejs.org/), WebGPURenderer, and TSL. Explore Manhattan on foot, by car, by bicycle, or by helicopter — with GTA-style missions, weapons and a wanted system.

[Try it live](https://meow-city.onrender.com/)

## Playing

- Switch between **Person**, **Car**, **Moto**, and **Helicopter** with the mode buttons or keys `1`–`4`. Open the vehicle picker to choose a car body, the blue NYC Motorbike, or the green Courier Motorbike. Your selection is saved and keeps working after a reload.
- Press **E** or the **Steal vehicle / Get out** button to exit the current ride or take the nearest traffic car. The stolen vehicle's body type and paint carry over into the player car.
- Use the **Pizza** and **Taxi** shortcut buttons or the **All missions** board to jump directly into Pizza Delivery (pizza pickup plus three stops) or Taxi Fares (yellow cab waypoint run).
- The campaign runs through pizza delivery, taxi fares, package delivery, street racing, sightseeing, bike courier, survival, and a helicopter sky tour. Pizza pickups rotate between four corners of Manhattan, and each run asks for three drop-offs. Finish the whole campaign to advance a level: rewards rise and the route changes.
- Missions must be completed in order and in the required mode. Check the mission card for the current stop, distance, and countdown. Pickups are marked orange, drop-offs blue, and the finish orange-red.
- Open the full map with `M`. It draws the active mission guide route with every remaining stop; a manual waypoint is used when no mission is active. On touch screens a compact live minimap now stays above the movement controls.

## Make it your own

Fork it, remix it, improve it, break it. Make games, animations, films, experiments, or something completely different. Use it as a starting point and take it wherever you want. Have fun!

Bringing it to your own city? [PORTING.md](PORTING.md) maps out what's reusable, what reads replaceable data, and what's New York through and through.

Explore other cities and community remixes in [Slop Cities](https://github.com/zz85/slop-cities).

## License and data

The project code is available under the [MIT License](LICENSE).

Geographic data: NYC Open Data (including [building footprints and heights](https://data.cityofnewyork.us/City-Government/BUILDING/5zhs-2jue) and [tree locations](https://data.cityofnewyork.us/Environment/Forestry-Tree-Points/hn5i-inap)), [MTA subway entrances](https://data.ny.gov/Transportation/MTA-Subway-Entrances-and-Exits-2024/i9wp-a4ja), and © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL). Third-party data and dependencies retain their respective licenses.
