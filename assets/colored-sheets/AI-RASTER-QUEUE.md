# AI Raster Coloring Queue

Prioritized backlog of bundled coloring sheets that benefit from the painterly `image-generator` pipeline (`assets/colored-sheets/ai-rasters/`) instead of flat flood-fill (`region-plans.json`).

## Complexity Benchmark

- **Reference benchmark:** `vehicles-storybook-cable-car` (*Hillside Cable Car*: `14,306` SVG path commands, `120` capped regions, `98.6 KB`).
- **Threshold rule for new and existing sheets:** Route a sheet to `image-generator` whenever:
  1. `enclosedAreaPct < 8%` (open-stroke sketch where flood-fill cannot reach interiors), **or**
  2. Non-geometric / non-stained-glass illustration with `>= 3,500` SVG path commands (or `>= 2,500` commands + `>= 90` enclosed regions).
- Stained-glass windows and geometric tile/mandala patterns are excluded from the queue because flat per-pane flood-fill already renders them cleanly.

**Current progress:** 169 AI rasters completed, 8 hand-colored overrides, 116 queued across 4 quota-sized batches.

## Batch 1: Remaining Pass 2 (already staged) (25)

| # | Sheet ID | Title | Category | Path Cmds | Regions | Size |
|---:|---|---|---|---:|---:|---:|
| 1 | `vehicles-fineline-orient-express` | Alpine Express Train | vehicles | 22,264 | 120 | 169.3 KB |
| 2 | `vehicles-nordic-fjord-ferry` | Scandinavian Fjord Ferry | vehicles | 18,563 | 120 | 134.4 KB |
| 3 | `vehicles-fineline-vintage-tram` | Old Town Vintage Tram | vehicles | 18,500 | 120 | 133.1 KB |
| 4 | `vehicles-fineline-vintage-biplane` | Vintage Biplane Over Cliffs | vehicles | 15,378 | 120 | 120.4 KB |
| 5 | `vehicles-storybook-cable-car` | Hillside Cable Car | vehicles | 14,306 | 120 | 98.6 KB |
| 6 | `space-nordic-cosmic-whale` | Nordic Celestial Star Whale | space | 13,905 | 120 | 108.6 KB |
| 7 | `vehicles-fineline-tall-ship` | Historic Three-Masted Tall Ship | vehicles | 13,367 | 120 | 99.2 KB |
| 8 | `vehicles-cozy-scooter-picnic` | Vintage Picnic Scooter | vehicles | 12,381 | 96 | 96.7 KB |
| 9 | `vehicles-nordic-viking-longship` | Nordic Viking Longship | vehicles | 12,204 | 120 | 101.9 KB |
| 10 | `space-fineline-space-station` | Orbital Wheel Space Station | space | 11,945 | 120 | 93.3 KB |
| 11 | `vehicles-cozy-bookmobile-van` | Cozy Bookmobile Van | vehicles | 11,202 | 120 | 82.5 KB |
| 12 | `vehicles-storybook-mountain-train` | Alpine Steam Train Viaduct | vehicles | 10,513 | 120 | 82.1 KB |
| 13 | `vehicles-storybook-zephyr-airship` | Cloud Explorer Airship | vehicles | 10,140 | 120 | 74.1 KB |
| 14 | `space-nordic-aurora-observatory` | Nordic Aurora Observatory | space | 10,129 | 96 | 82.4 KB |
| 15 | `vehicles-storybook-fireboat` | Harbor Rescue Fireboat | vehicles | 8,292 | 113 | 63.6 KB |
| 16 | `space-storybook-jupiter-balloon` | Cloud-Ship Over Jupiter | space | 8,186 | 120 | 64.8 KB |
| 17 | `vehicles-storybook-reef-submarine` | Coral Reef Explorer Submarine | vehicles | 5,909 | 120 | 50.4 KB |
| 18 | `vehicles-cozy-flower-truck` | Vintage Flower Delivery Truck | vehicles | 5,825 | 120 | 45.7 KB |
| 19 | `vehicles-storybook-icebreaker-ship` | Polar Icebreaker Ship | vehicles | 5,590 | 89 | 41.8 KB |
| 20 | `nasa-artemis-crew-launch` | Artemis Astronaut Crew | space | 4,850 | 120 | 40 KB |
| 21 | `vehicles-cozy-coffee-van` | Morning Espresso Mini-Van | vehicles | 4,613 | 120 | 34.8 KB |
| 22 | `space-storybook-crystal-planet` | Crystal Moon Discovery | space | 4,446 | 120 | 36.6 KB |
| 23 | `shapes-fineline-origami-garden` | Origami Crane Garden | shapes | 3,858 | 120 | 32 KB |
| 24 | `space-storybook-asteroid-explorer` | Asteroid Belt Explorer | space | 3,253 | 102 | 29.3 KB |
| 25 | `space-sun-mandala` | Radiant Sun Mandala | space | 682 | 92 | 208.2 KB |

## Batch 2: High complexity (>= 5,000 SVG path commands) (37)

| # | Sheet ID | Title | Category | Path Cmds | Regions | Size |
|---:|---|---|---|---:|---:|---:|
| 1 | `nature-coral-reef-turtle-octopus` | Sea Turtle & Octopus Reef | animals | 12,704 | 120 | 106.3 KB |
| 2 | `mythical-forest-dragon` | Moss & Leaf Woodland Dragon | mythical | 10,193 | 120 | 82.7 KB |
| 3 | `mythical-cozy-mushroom-bakery` | Fairy Mushroom Bakery | mythical | 9,050 | 120 | 66.3 KB |
| 4 | `people-apple-orchard-harvest` | Apple Orchard Harvest | people | 9,014 | 120 | 71.7 KB |
| 5 | `people-street-violinist` | Violinist in the Park | people | 8,404 | 120 | 72.6 KB |
| 6 | `space-cozy-star-greenhouse` | Orbital Glasshouse & Cat | space | 8,362 | 120 | 62.6 KB |
| 7 | `food-giant-sundae` | Giant Strawberry Ice Cream Sundae | food | 8,212 | 120 | 68.2 KB |
| 8 | `holidays-nordic-midsummer-wreath` | Nordic Midsummer Wreath | holidays | 8,143 | 120 | 65.2 KB |
| 9 | `animals-storybook-coral-octopus` | Octopus Seashell Band | animals | 8,036 | 120 | 66.9 KB |
| 10 | `everyday-steam-train-bridge` | Steam Train Over Stone Bridge | vehicles | 8,020 | 120 | 64.1 KB |
| 11 | `nature-sleepy-owl-lanterns` | Sleepy Owl & Moon Lanterns | animals | 7,893 | 120 | 65.7 KB |
| 12 | `mythical-cozy-dragon-teahouse` | Baby Dragon's Teahouse | mythical | 7,853 | 120 | 57.7 KB |
| 13 | `mythical-storybook-kitsune-shrine` | Nine-Tailed Fox at Torii Gate | mythical | 7,577 | 120 | 60.3 KB |
| 14 | `people-treehouse-club-friends` | Treehouse Club Friends | people | 7,419 | 120 | 58.4 KB |
| 15 | `everyday-garden-robot` | Garden Robot Watering Flowers | everyday | 7,321 | 120 | 60.4 KB |
| 16 | `people-picnic-feast` | Friends Picnic Feast | people | 7,196 | 120 | 60.9 KB |
| 17 | `everyday-cozy-plant-shelf` | Sunny Plant & Cat Shelf | everyday | 7,166 | 120 | 53.2 KB |
| 18 | `holidays-lunar-new-year-dragon` | Lunar New Year Lantern Dragon | holidays | 6,986 | 120 | 57.4 KB |
| 19 | `people-sunny-park-playground` | Sunny Park Playground | people | 6,797 | 120 | 54.9 KB |
| 20 | `space-astronaut-sloth` | Astronaut Sloth & Space Donuts | space | 6,680 | 120 | 57.9 KB |
| 21 | `food-cozy-bento-picnic` | Cute Animal Bento Picnic | food | 6,653 | 120 | 55.3 KB |
| 22 | `food-cozy-ramen-stall` | Late-Night Ramen Stall | food | 6,381 | 120 | 47.1 KB |
| 23 | `people-kids-bug-explorers` | Kids Bug Exploring | people | 6,327 | 120 | 55.9 KB |
| 24 | `food-cozy-tiny-bakery` | Cozy Corner Bakery | food | 6,293 | 120 | 47.3 KB |
| 25 | `everyday-hot-air-balloon` | Bear in Hot Air Balloon | vehicles | 6,283 | 101 | 51.3 KB |
| 26 | `space-astronaut-moon-mission` | Astronaut & Moon Rover Mission | space | 6,122 | 102 | 54.3 KB |
| 27 | `everyday-monster-truck` | Jumping Monster Truck | vehicles | 6,064 | 120 | 49.1 KB |
| 28 | `nature-botanical-plants` | Sunny Botanical Plants | nature | 5,869 | 120 | 50.5 KB |
| 29 | `everyday-cozy-craft-desk` | Cozy Art & Sewing Desk | everyday | 5,824 | 120 | 45.3 KB |
| 30 | `mythical-ice-dragon` | Frost Crystal Dragon | mythical | 5,714 | 120 | 45.1 KB |
| 31 | `space-cozy-planet-camp` | Cozy Asteroid Campsite | space | 5,592 | 120 | 46.1 KB |
| 32 | `food-fineline-patisserie-display` | Parisian Patisserie Stand | food | 5,509 | 120 | 46.2 KB |
| 33 | `people-ramen-shop-chef` | Ramen Shop Chef | people | 5,447 | 120 | 47.3 KB |
| 34 | `nature-pirate-puppy` | Pirate Puppy & Treasure Chest | animals | 5,281 | 120 | 44.7 KB |
| 35 | `space-nordic-mars-poster` | Nordic Mars Exploration Poster | space | 5,185 | 120 | 41.5 KB |
| 36 | `everyday-cozy-laundry-balcony` | Sunny Flower Balcony | everyday | 5,168 | 120 | 39.2 KB |
| 37 | `opendoodles-plant` | Potted Plant Care | nature | 5,041 | 25 | 91 KB |

## Batch 3: Medium-high complexity (3,500 to 4,999 path commands) (33)

| # | Sheet ID | Title | Category | Path Cmds | Regions | Size |
|---:|---|---|---|---:|---:|---:|
| 1 | `mythical-eastern-dragon` | Celestial Eastern Dragon | mythical | 4,850 | 103 | 43.5 KB |
| 2 | `food-cozy-danish-bakery` | Scandinavian Pastry Counter | food | 4,836 | 120 | 38.4 KB |
| 3 | `nature-cozy-bear-mushroom` | Cozy Bear & Mushroom House | animals | 4,793 | 112 | 42.2 KB |
| 4 | `people-hammock-reading` | Relaxing in a Hammock | people | 4,724 | 120 | 46.7 KB |
| 5 | `space-storybook-alien-garden` | Alien Flower Garden Planet | space | 4,669 | 120 | 40.6 KB |
| 6 | `vehicles-cozy-pine-camper` | Cozy Camper Van in the Pines | vehicles | 4,656 | 120 | 37.1 KB |
| 7 | `nature-cozy-terrarium-jar` | Moss & Mushroom Terrarium | nature | 4,618 | 97 | 38.2 KB |
| 8 | `people-cozy-artist-loft` | Rainy Window Artist Desk | people | 4,394 | 120 | 35 KB |
| 9 | `nps-ancient-stromatolite-reef` | Ancient Stromatolite Reef | nature | 4,341 | 37 | 32.7 KB |
| 10 | `bnf-vintage-doll-and-toy-duck` | Vintage Doll & Toy Duck | everyday | 4,268 | 31 | 34.7 KB |
| 11 | `everyday-cozy-bookshop-cat` | Cozy Corner Bookshop & Cat | everyday | 4,241 | 120 | 30.1 KB |
| 12 | `nps-prehistoric-fish` | Prehistoric Lake Fish | animals | 4,227 | 17 | 31.6 KB |
| 13 | `people-kids-planting-garden` | Kids Planting a Garden | people | 4,220 | 120 | 39.1 KB |
| 14 | `mythical-wizard-cat` | Wizard Kitten & Spellbooks | mythical | 4,195 | 117 | 36.7 KB |
| 15 | `food-nordic-fika-table` | Swedish Fika Table | food | 4,156 | 120 | 40.9 KB |
| 16 | `animals-cozy-red-panda` | Red Panda in a Bamboo Hammock | animals | 4,077 | 96 | 36.2 KB |
| 17 | `nps-ice-age-condor` | Ice Age California Condor | animals | 4,053 | 32 | 33 KB |
| 18 | `holiday-fireworks-celebration` | Fireworks & Party Cake | holidays | 4,053 | 120 | 41 KB |
| 19 | `space-cardboard-box-spaceship` | Cardboard Box Spaceship | space | 3,959 | 84 | 33.1 KB |
| 20 | `holidays-cozy-valentine-bakery` | Heart Cookie Kitchen | holidays | 3,884 | 120 | 30.8 KB |
| 21 | `everyday-sunny-farm-tractor` | Farm Tractor & Barn Friends | vehicles | 3,845 | 120 | 32.7 KB |
| 22 | `people-kids-feeding-ducks` | Feeding Ducks at the Pond | people | 3,827 | 89 | 35.8 KB |
| 23 | `mythical-water-dragon` | Ocean Coral Dragon | mythical | 3,793 | 120 | 38.9 KB |
| 24 | `food-cozy-pie-windowsill` | Apple Pie Windowsill | food | 3,767 | 120 | 28.1 KB |
| 25 | `space-cozy-comet-diner` | Retro Space Diner | space | 3,765 | 120 | 31.5 KB |
| 26 | `bnf-vintage-bunny-bird-plane` | Bunny Flying a Bird Plane | vehicles | 3,751 | 54 | 32.3 KB |
| 27 | `everyday-sunny-treehouse` | Sunny Treehouse & Swing | everyday | 3,743 | 94 | 30.6 KB |
| 28 | `bnf-vintage-circus-lion-tamer` | Vintage Circus Lion & Ringmaster (1920s) | people | 3,623 | 83 | 29.5 KB |
| 29 | `everyday-happy-steam-train` | Happy Steam Train | vehicles | 3,570 | 120 | 31.9 KB |
| 30 | `space-rocket-moon` | Rocket Ship & Smiling Moon | space | 3,561 | 85 | 34.8 KB |
| 31 | `christmas-penguin-carolers` | Christmas Penguin Carolers | holidays | 3,536 | 120 | 33.8 KB |
| 32 | `everyday-cozy-reading-corner` | Hyggelig Reading Armchair | everyday | 3,512 | 101 | 26.2 KB |
| 33 | `everyday-cozy-campsite-tent` | Cozy Pine Campsite | everyday | 3,509 | 92 | 30.3 KB |

## Batch 4: Dense scenes (2,500 to 3,499 path commands, >= 90 regions) (21)

| # | Sheet ID | Title | Category | Path Cmds | Regions | Size |
|---:|---|---|---|---:|---:|---:|
| 1 | `food-storybook-picnic-blanket` | Park Picnic Feast | food | 3,456 | 120 | 28.8 KB |
| 2 | `food-storybook-pizza-oven` | Fox Chef's Pizza Oven | food | 3,444 | 120 | 27.9 KB |
| 3 | `holiday-easter-basket` | Spring Easter Basket | holidays | 3,432 | 120 | 35.9 KB |
| 4 | `space-cozy-saturn-cafe` | Saturn Ring Coffee Shop | space | 3,430 | 95 | 27.2 KB |
| 5 | `everyday-cozy-attic-studio` | Sunlit Attic Painting Loft | everyday | 3,396 | 120 | 27.5 KB |
| 6 | `people-cake-decorating-chef` | Pastry Chef Decorating a Cake | people | 3,392 | 113 | 31.5 KB |
| 7 | `people-blanket-fort-storytime` | Blanket Fort Storytime | people | 3,323 | 107 | 29.4 KB |
| 8 | `people-playing-park` | Playing at the Park | people | 3,293 | 96 | 32.1 KB |
| 9 | `space-cozy-moon-cottage` | Little Crater Moon Cottage | space | 3,167 | 102 | 26.3 KB |
| 10 | `vehicles-classic-bicycle` | Sunny Bicycle | vehicles | 3,150 | 119 | 26.1 KB |
| 11 | `everyday-cozy-rainy-window` | Rainy Day Window Nook | everyday | 3,085 | 119 | 24.6 KB |
| 12 | `archive-ornate-sailboat-waves` | Ornamental Sailboat on Waves | vehicles | 3,054 | 98 | 23.4 KB |
| 13 | `archive-palm-beach-holiday` | Palm Tree Beach Holiday | nature | 3,022 | 118 | 22.2 KB |
| 14 | `food-taco-fiesta` | Crunchy Taco & Avocado | food | 2,991 | 96 | 31 KB |
| 15 | `holiday-mosaic-heart` | Stained-Glass Mosaic Heart | holidays | 2,974 | 120 | 102.4 KB |
| 16 | `mythical-origami-dragon` | Origami Paper Dragon | mythical | 2,890 | 120 | 21.7 KB |
| 17 | `moon-rover` | Moon Rover | space | 2,833 | 120 | 23.2 KB |
| 18 | `holiday-valentine-envelope` | Valentine Love Letter | holidays | 2,824 | 120 | 29.6 KB |
| 19 | `food-cozy-pretzel-stand` | Warm Pretzel Cart | food | 2,759 | 120 | 24.2 KB |
| 20 | `nps-trilobite-fossil` | Prehistoric Trilobite | animals | 2,721 | 94 | 27 KB |
| 21 | `mythical-cheeky-goblin` | Cheeky Treasure Goblin | mythical | 2,632 | 120 | 30.1 KB |
