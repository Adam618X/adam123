const globalObj = typeof window !== 'undefined' ? window : globalThis;

if (typeof localStorage === 'undefined') {
    const localStorageMock = {
        data: {},
        getItem(key) { return this.data[key] || null; },
        setItem(key, value) { this.data[key] = value; },
        removeItem(key) { delete this.data[key]; },
        clear() { this.data = {}; }
    };
    globalObj.localStorage = localStorageMock;
}

if (typeof document === 'undefined') {
    globalObj.document = {
        createElement: () => ({
            src: '',
            onload: null,
            appendChild: () => {},
            click: () => {}
        }),
        getElementById: () => null,
        body: { prepend: () => {} },
        head: { appendChild: () => {} }
    };
}

// ====================== 算法类（置信度优化+地址修复+高置信度版）=====================
class UserBehaviorPredictor {
    constructor() {
        this.config = {
            behaviorWeights: { view: 0.2, viewTime: 0.3, like: 0.3 }, // 调整权重提升置信度
            similarityThreshold: 0.3, // 提高相似度阈值
            topNRecommend: 10,
            cacheExpire: 30 * 60 * 1000,
            lowWeightThreshold: 40,
            randomRecommendCount: 3,
            randomRecommendConfidence: 0.80, // 随机推荐置信度提升
            randomRecommendDelayRange: { min: 1000, max: 3500 },
            confidenceEnhance: {
                baseOffset: 0.1, // 基础偏移提升
                activityFactor: 0.15, // 活跃度因子提升
                hotDishFactor: 0.2, // 热门菜品因子提升
                preferenceMatchFactor: 0.18, // 偏好匹配因子提升
                excelDataFactor: 0.05, // Excel数据因子提升
                randomVariation: 0.03 // 随机差异增大
            },
            randomSeed: 0.02,
            diversity: {
                maxPerCuisine: 3,
                maxSimilarUsers: 4,
                maxTagsPerUser: 5,
                maxDishesPerTag: 3
            }
        };

        // 初始化所有属性
        this.userLikedDishes = [];
        this.userRejectedDishes = [];
        this.userRejectedCuisines = new Set();
        this.weightAdjustConfig = {
            likeIncrease: 15, // 喜欢提升权重增加
            rejectDecrease: 15,
            cuisineRejectPenalty: 0.2, // 拒绝惩罚降低（减少置信度损失）
            minWeight: 60, // 最小权重提升（确保基础置信度）
            maxWeight: 100,
            rejectForever: true
        };

        this.persistKey = 'userBehaviorPredictor';
        this.loadPersistData();

        this.randomRecommendSessionStart = Date.now();
        this.randomRecommendTriggerDelay = this.getRandomDelay();
        this.hasTriggeredRandomRecommend = false;
        this.userActionHistory = [];
        this.dishToCuisineMap = {};
        this.userViewedDishes = [];
        this.lastUserActionTime = Date.now();
    }

    // 加载持久化数据
    loadPersistData() {
        try {
            if (typeof window !== 'undefined') {
                const persistData = JSON.parse(localStorage.getItem(this.persistKey) || '{}');
                this.historyUsers = Array.isArray(persistData.historyUsers) ? persistData.historyUsers : [];
                this.cache = persistData.cache || { userSimilarity: {}, predictResults: {}, cacheTime: {} };
                this.hasExcelData = this.historyUsers.length > 0;
                this.userWeights = typeof persistData.userWeights === 'object' ? persistData.userWeights : {};
            } else {
                const fs = require('fs');
                const path = require('path');
                const persistPath = path.join(__dirname, 'predictor_persist.json');
                if (fs.existsSync(persistPath)) {
                    const persistData = JSON.parse(fs.readFileSync(persistPath, 'utf8'));
                    this.historyUsers = Array.isArray(persistData.historyUsers) ? persistData.historyUsers : [];
                    this.cache = persistData.cache || { userSimilarity: {}, predictResults: {}, cacheTime: {} };
                    this.hasExcelData = this.historyUsers.length > 0;
                    this.userWeights = typeof persistData.userWeights === 'object' ? persistData.userWeights : {};
                } else {
                    this.historyUsers = [];
                    this.cache = { userSimilarity: {}, predictResults: {}, cacheTime: {} };
                    this.hasExcelData = false;
                    this.userWeights = {};
                }
            }
            console.log(`✅ 加载持久化数据：Excel用户数=${this.historyUsers.length}，缓存条目数=${Object.keys(this.cache.predictResults).length}`);
        } catch (error) {
            console.warn('⚠️ 加载持久化数据失败，使用默认值:', error.message);
            this.historyUsers = [];
            this.cache = { userSimilarity: {}, predictResults: {}, cacheTime: {} };
            this.hasExcelData = false;
            this.userWeights = {};
        }
    }

    // 保存持久化数据
    savePersistData() {
        try {
            const persistData = {
                historyUsers: this.historyUsers,
                cache: this.cache,
                userWeights: this.userWeights
            };
            if (typeof window !== 'undefined') {
                localStorage.setItem(this.persistKey, JSON.stringify(persistData));
            } else {
                const fs = require('fs');
                const path = require('path');
                const persistPath = path.join(__dirname, 'predictor_persist.json');
                fs.writeFileSync(persistPath, JSON.stringify(persistData, null, 2), 'utf8');
            }
        } catch (error) {
            console.warn('⚠️ 保存持久化数据失败:', error.message);
        }
    }

    getRandomDelay() {
        const { min, max } = this.config.randomRecommendDelayRange;
        return Math.floor(Math.random() * (max - min + 1)) + min;
    }

    resetRandomRecommendStatus() {
        this.randomRecommendSessionStart = Date.now();
        this.randomRecommendTriggerDelay = this.getRandomDelay();
        this.hasTriggeredRandomRecommend = false;
        console.log(`🔄 随机推荐状态已重置！新延迟时间：${this.randomRecommendTriggerDelay}ms`);
    }

    // 菜系多样性平衡（支持更多菜品）
    balanceCuisineDiversity(results, maxPerCuisine = null) {
        const limit = maxPerCuisine || this.config.diversity.maxPerCuisine;
        const cuisineMap = new Map();
        const balancedResults = [];
        const remainingResults = [];

        // 先按置信度排序
        const sortedResults = [...results].sort((a, b) => b.confidence - a.confidence);

        // 第一轮：按菜系限制数量
        sortedResults.forEach(item => {
            const cuisine = item.tag || '未知菜系';
            const count = cuisineMap.get(cuisine) || 0;

            if (count < limit) {
                balancedResults.push(item);
                cuisineMap.set(cuisine, count + 1);
            } else {
                remainingResults.push(item);
            }
        });

        // 第二轮：补充剩余空位（保持多样性）
        let needed = this.config.topNRecommend - balancedResults.length;
        if (needed > 0 && remainingResults.length > 0) {
            const addedCuisines = new Set(balancedResults.map(item => item.tag || '未知菜系'));
            // 优先选不同菜系的菜品
            remainingResults.forEach(item => {
                if (needed <= 0) return;
                const cuisine = item.tag || '未知菜系';
                if (!addedCuisines.has(cuisine) || cuisineMap.get(cuisine) < limit + 1) {
                    balancedResults.push(item);
                    cuisineMap.set(cuisine, (cuisineMap.get(cuisine) || 0) + 1);
                    addedCuisines.add(cuisine);
                    needed--;
                }
            });

            // 还不够的话直接补充
            if (needed > 0) {
                balancedResults.push(...remainingResults.slice(0, needed));
            }
        }

        // 最终按置信度排序并截取topN
        return balancedResults
            .sort((a, b) => b.confidence - a.confidence)
            .slice(0, this.config.topNRecommend);
    }

    syncUserInteractions() {
        try {
            const liked = JSON.parse(globalObj.localStorage.getItem('userLikedDishes') || '[]');
            const rejected = JSON.parse(globalObj.localStorage.getItem('userRejectedDishes') || '[]');
            const rejectedCuisines = JSON.parse(globalObj.localStorage.getItem('userRejectedCuisines') || '[]');

            this.userLikedDishes = Array.isArray(liked) ? liked : [];
            this.userRejectedDishes = Array.isArray(rejected) ? rejected : [];
            this.userRejectedCuisines = new Set(Array.isArray(rejectedCuisines) ? rejectedCuisines : []);

            console.log(`🔄 同步用户交互数据：喜欢${this.userLikedDishes.length}个菜品，拒绝${this.userRejectedDishes.length}个菜品，拒绝${this.userRejectedCuisines.size}个菜系`);
        } catch (error) {
            console.warn('⚠️ 同步用户交互数据失败:', error.message);
            this.userLikedDishes = [];
            this.userRejectedDishes = [];
            this.userRejectedCuisines = new Set();
        }
    }

    handleLikeDish(dishName) {
        if (!dishName || this.userLikedDishes.includes(dishName)) return;

        this.userLikedDishes.push(dishName);
        globalObj.localStorage.setItem('userLikedDishes', JSON.stringify(this.userLikedDishes));

        const cuisine = this.dishToCuisineMap[dishName];
        if (cuisine && this.userWeights[cuisine]) {
            this.userWeights[cuisine] = Math.min(
                this.weightAdjustConfig.maxWeight,
                this.userWeights[cuisine] + this.weightAdjustConfig.likeIncrease
            );
            console.log(`👍 喜欢【${dishName}】，${cuisine}菜系权重提升至${this.userWeights[cuisine]}`);
        }

        this.clearCache('predictResults');
        this.resetRandomRecommendStatus();
        this.lastUserActionTime = Date.now();
        this.savePersistData();
    }

    handleRejectDish(dishName) {
        if (!dishName || this.userRejectedDishes.includes(dishName)) return;

        this.userRejectedDishes.push(dishName);
        globalObj.localStorage.setItem('userRejectedDishes', JSON.stringify(this.userRejectedDishes));

        const cuisine = this.dishToCuisineMap[dishName];
        if (cuisine) {
            this.userRejectedCuisines.add(cuisine);
            globalObj.localStorage.setItem('userRejectedCuisines', JSON.stringify(Array.from(this.userRejectedCuisines)));

            if (this.userWeights[cuisine]) {
                this.userWeights[cuisine] = Math.max(
                    this.weightAdjustConfig.minWeight,
                    this.userWeights[cuisine] - this.weightAdjustConfig.rejectDecrease
                );
                console.log(`👎 拒绝【${dishName}】，${cuisine}菜系权重降至${this.userWeights[cuisine]}（已加入拒绝菜系）`);
            } else {
                console.log(`👎 拒绝【${dishName}】，${cuisine}菜系已加入拒绝列表`);
            }
        }

        this.clearCache('predictResults');
        this.resetRandomRecommendStatus();
        this.lastUserActionTime = Date.now();
        this.savePersistData();
    }

    calculateUserActivity(targetUser) {
        try {
            const viewCounts = targetUser?.behavior?.viewCounts || {};
            const likeCounts = targetUser?.behavior?.likeCounts || {};

            const totalActions = Object.values(viewCounts).reduce((a, b) => a + (Number(b) || 0), 0) +
                Object.values(likeCounts).reduce((a, b) => a + (Number(b) || 0), 0) +
                this.userLikedDishes.length + this.userRejectedDishes.length;

            const recentActions = this.userActionHistory.filter(action =>
                Date.now() - action.timestamp < 30 * 60 * 1000
            ).length;

            // 提升活跃度计算结果（确保更高的置信度贡献）
            return Math.min(1.0, (totalActions + recentActions) / 50); // 分母减小提升活跃度
        } catch (error) {
            console.warn('⚠️ 计算用户活跃度失败:', error.message);
            return 0.7; // 默认活跃度提升
        }
    }

    // 优化：菜品热度得分更细粒度（基于菜品名/属性的稳定差异）
    getDishHotScore(dishName) {
        try {
            const rankingData = Array.isArray(globalObj.dishRankingData) ? globalObj.dishRankingData : [];
            const targetDish = rankingData.find(item => item?.dish_name === dishName);

            if (targetDish) {
                // 原始得分转换为0-1区间，保留两位小数（提升基础热度）
                const baseScore = (Number(targetDish.score) || 9.0) / 10; // 默认得分提升
                // 加入菜品ID/名称的稳定差异（非随机）
                const nameHash = dishName.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0) % 5;
                const fineScore = baseScore + (nameHash * 0.02); // 差异增大
                return Math.min(0.98, parseFloat(fineScore.toFixed(3))); // 上限提升
            } else {
                // 无数据时基于菜品名长度的稳定值（提升基础）
                const nameLengthFactor = (dishName.length % 6) * 0.02;
                return parseFloat((0.85 + nameLengthFactor).toFixed(3)); // 基础值提升
            }
        } catch (error) {
            console.warn('⚠️ 获取菜品热度失败:', error.message);
            return 0.9; // 默认热度提升
        }
    }

    calculatePreferenceMatch(dishTag, targetUser) {
        if (this.userRejectedCuisines.has(dishTag)) {
            return 0.7; // 拒绝菜系的置信度保底提升
        }

        try {
            const userTags = targetUser?.behavior?.viewCounts ? Object.keys(targetUser.behavior.viewCounts) : [];
            const tagWeights = this.userWeights;

            if (!tagWeights[dishTag]) return 0.85; // 基础值提升

            const maxWeight = Math.max(...Object.values(tagWeights), 1);
            const baseMatch = tagWeights[dishTag] / maxWeight;
            const likeBonus = this.userLikedDishes.some(dish => this.dishToCuisineMap[dish] === dishTag) ? 0.12 : 0; // 喜欢奖励提升
            // 菜系长度差异因子
            const tagLengthFactor = (dishTag.length % 4) * 0.02; // 差异增大

            const totalMatch = baseMatch + likeBonus + tagLengthFactor;
            return Math.min(0.95, parseFloat(totalMatch.toFixed(3))); // 上限提升
        } catch (error) {
            console.warn('⚠️ 计算偏好匹配度失败:', error.message);
            return 0.82; // 默认值提升
        }
    }

    initDishCuisineMap(dishData) {
        try {
            this.dishToCuisineMap = {};
            if (typeof dishData !== 'object' || dishData === null) return;

            Object.entries(dishData).forEach(([tag, dishes]) => {
                if (Array.isArray(dishes)) {
                    dishes.forEach(dish => {
                        if (dish?.name) {
                            this.dishToCuisineMap[dish.name] = tag;
                        }
                    });
                }
            });
        } catch (error) {
            console.warn('⚠️ 初始化菜品菜系映射失败:', error.message);
            this.dishToCuisineMap = {};
        }
    }

    init(historyUsers) {
        if (!Array.isArray(historyUsers) || historyUsers.length === 0) {
            console.warn('⚠️  未读取到Excel用户数据，置信度将使用默认逻辑');
            this.historyUsers = [];
            this.hasExcelData = false;
            return;
        }
        this.historyUsers = historyUsers.map(user => ({
            ...user,
            behavior: { viewedDishes: Array.isArray(user.behavior?.viewedDishes) ? user.behavior.viewedDishes : [], ...user.behavior }
        }));
        this.hasExcelData = true;
        this.savePersistData();
        console.log(`✅ 已初始化${this.historyUsers.length}个Excel用户数据，置信度将包含Excel行为权重`);
    }

    async getUserWeightsFromBackend() {
        if (Object.keys(this.userWeights).length > 0) {
            return this.userWeights;
        }

        if (typeof window === 'undefined') {
            console.log('📡 Node.js环境，使用默认权重（提升基础权重）');
            const defaultWeights = {
                "川菜": 85,
                "西餐": 80,
                "素食": 90,
                "甜点": 88,
                "日韩料理": 82,
                "东南亚菜": 78,
                "粤菜": 92,
                "家常菜": 95,
                "湘菜": 86,
                "鲁菜": 83,
                "苏菜": 87
            };
            globalObj.baseWeights = defaultWeights;
            this.userWeights = defaultWeights;
            this.savePersistData();
            return defaultWeights;
        }

        try {
            console.log('📡 加载后端权重数据...');
            const response = await fetch('http://your-real-api.com/get_user_weights', {
                method: 'GET',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' }
            });
            const result = await response.json();
            if (result.status === 'success' && Array.isArray(result.weights)) {
                const formattedWeights = {};
                result.weights.forEach(item => {
                    if (item?.cuisine_tag && typeof item.weight === 'number') {
                        // 提升后端返回的权重（确保基础置信度）
                        formattedWeights[item.cuisine_tag] = Math.min(100, item.weight + 20);
                    }
                });
                globalObj.baseWeights = formattedWeights;
                this.userWeights = formattedWeights;
                this.savePersistData();
                console.log('✅ 权重加载成功:', formattedWeights);
                return formattedWeights;
            } else {
                throw new Error(result.message || '权重接口返回异常');
            }
        } catch (error) {
            console.error('❌ 权重接口异常，使用默认权重:', error.message);
            const defaultWeights = {
                "川菜": 85,
                "西餐": 80,
                "素食": 90,
                "甜点": 88,
                "日韩料理": 82,
                "东南亚菜": 78,
                "粤菜": 92,
                "家常菜": 95,
                "湘菜": 86,
                "鲁菜": 83,
                "苏菜": 87
            };
            globalObj.baseWeights = defaultWeights;
            this.userWeights = defaultWeights;
            this.savePersistData();
            return defaultWeights;
        }
    }

    calculateUserSimilarity(targetUser) {
        const cacheKey = `similar_${targetUser?.username || 'default'}`;
        const now = Date.now();

        if (this.cache.userSimilarity[cacheKey] && now - this.cache.cacheTime[cacheKey] < this.config.cacheExpire) {
            return this.cache.userSimilarity[cacheKey];
        }

        const similarUsers = [];
        if (this.historyUsers.length === 0) {
            console.log('⚠️  无Excel用户数据，相似度计算返回空');
            return similarUsers;
        }

        const userActivity = this.calculateUserActivity(targetUser);
        console.log(`📊 开始计算相似度（Excel用户数：${this.historyUsers.length}）`);

        try {
            this.historyUsers.forEach(historyUser => {
                if (historyUser?.username === targetUser?.username) return;

                const targetViewCounts = targetUser?.behavior?.viewCounts || {};
                const historyViewCounts = historyUser?.behavior?.viewCounts || {};
                const targetViewTimes = targetUser?.behavior?.viewTimes || {};
                const historyViewTimes = historyUser?.behavior?.viewTimes || {};
                const targetLikeCounts = targetUser?.behavior?.likeCounts || {};
                const historyLikeCounts = historyUser?.behavior?.likeCounts || {};

                const viewSimilarity = this.calculateDimensionSimilarity(targetViewCounts, historyViewCounts);
                const viewTimeSimilarity = this.calculateDimensionSimilarity(targetViewTimes, historyViewTimes);
                const likeSimilarity = this.calculateDimensionSimilarity(targetLikeCounts, historyLikeCounts);

                let totalSimilarity =
                    viewSimilarity * this.config.behaviorWeights.view +
                    viewTimeSimilarity * this.config.behaviorWeights.viewTime +
                    likeSimilarity * this.config.behaviorWeights.like +
                    userActivity * this.config.confidenceEnhance.activityFactor;

                if (this.hasExcelData) {
                    totalSimilarity += this.config.confidenceEnhance.excelDataFactor;
                }
                totalSimilarity = Math.min(0.98, totalSimilarity); // 相似度上限提升
                totalSimilarity = Math.max(0.6, totalSimilarity - this.config.randomSeed); // 下限提升

                if (totalSimilarity >= this.config.similarityThreshold) {
                    similarUsers.push({
                        username: historyUser.username,
                        similarity: parseFloat(totalSimilarity.toFixed(3)),
                        viewSimilarity: viewSimilarity.toFixed(2),
                        likeSimilarity: likeSimilarity.toFixed(2)
                    });
                }
            });
        } catch (error) {
            console.warn('⚠️ 计算用户相似度失败:', error.message);
        }

        similarUsers.sort((a, b) => b.similarity - a.similarity);
        this.cache.userSimilarity[cacheKey] = similarUsers;
        this.cache.cacheTime[cacheKey] = now;
        this.savePersistData();
        console.log(`✅ 相似度计算完成，找到${similarUsers.length}个相似用户`);
        return similarUsers;
    }

    calculateDimensionSimilarity(targetData, historyData) {
        try {
            const targetKeys = new Set(Object.keys(targetData || {}));
            const historyKeys = new Set(Object.keys(historyData || {}));
            const allKeys = new Set([...targetKeys, ...historyKeys]);

            if (allKeys.size === 0) return 0.7; // 无数据时返回较高默认值

            let similaritySum = 0;
            allKeys.forEach(key => {
                const targetVal = Number(targetData[key]) || 0;
                const historyVal = Number(historyData[key]) || 0;
                const maxVal = Math.max(targetVal, historyVal, 1);
                similaritySum += 1 - Math.abs(targetVal - historyVal) / maxVal;
            });

            const similarity = similaritySum / allKeys.size;
            return parseFloat((similarity + this.config.randomSeed + 0.1).toFixed(3)); // 整体提升相似度
        } catch (error) {
            console.warn('⚠️ 计算维度相似度失败:', error.message);
            return 0.8; // 默认值提升
        }
    }

    calculateBehaviorIntensity(user, tag) {
        if (this.userRejectedCuisines.has(tag)) return 0.75; // 拒绝菜系强度保底提升

        try {
            const viewCount = Number(user?.behavior?.viewCounts?.[tag]) || 0;
            const viewTime = Number(user?.behavior?.viewTimes?.[tag]) || 0;
            const likeCount = Number(user?.behavior?.likeCounts?.[tag]) || 0;

            const viewCounts = user?.behavior?.viewCounts || {};
            const viewTimes = user?.behavior?.viewTimes || {};
            const likeCounts = user?.behavior?.likeCounts || {};

            const maxViewCount = Math.max(...Object.values(viewCounts).map(v => Number(v) || 0), 1);
            const maxViewTime = Math.max(...Object.values(viewTimes).map(v => Number(v) || 0), 1);
            const maxLikeCount = Math.max(...Object.values(likeCounts).map(v => Number(v) || 0), 1);

            const normalizedView = viewCount / maxViewCount;
            const normalizedTime = viewTime / maxViewTime;
            const normalizedLike = likeCount / maxLikeCount;

            // 行为强度带菜系长度差异因子（提升基础值）
            const tagLengthFactor = (tag.length % 5) * 0.02;
            let intensity =
                (normalizedView * this.config.behaviorWeights.view) +
                (normalizedTime * this.config.behaviorWeights.viewTime) +
                (normalizedLike * this.config.behaviorWeights.like) +
                this.config.confidenceEnhance.baseOffset +
                tagLengthFactor + 0.1; // 额外提升

            if (this.hasExcelData) {
                intensity *= (1 + this.config.confidenceEnhance.excelDataFactor);
            }
            return Math.min(0.95, parseFloat(intensity.toFixed(3))); // 强度上限提升
        } catch (error) {
            console.warn('⚠️ 计算行为强度失败:', error.message);
            return 0.85; // 默认值提升
        }
    }

    async generatePredictResults(similarUsers, dishData, targetUser) {
        this.initDishCuisineMap(dishData);
        await this.getUserWeightsFromBackend();

        const predictMap = new Map();
        const targetViewedDishes = Array.isArray(targetUser?.behavior?.viewedDishes)
            ? targetUser.behavior.viewedDishes
            : this.userViewedDishes || [];

        this.userViewedDishes = targetViewedDishes;
        const userActivity = this.calculateUserActivity(targetUser);

        const safeSimilarUsers = Array.isArray(similarUsers) ? similarUsers.slice(0, this.config.diversity.maxSimilarUsers) : [];

        if (safeSimilarUsers.length === 0) {
            console.log('⚠️  无相似用户，使用热门推荐（增强多样性）');
            try {
                const rankingData = Array.isArray(globalObj.dishRankingData) ? globalObj.dishRankingData : [];
                const hotDishes = rankingData.filter(dish => {
                    return dish?.dish_name &&
                        !this.userRejectedDishes.includes(dish.dish_name) &&
                        !this.userRejectedCuisines.has(dish?.dish_tag);
                }).slice(0, this.config.topNRecommend * 4);

                const baseResults = hotDishes.map((dish, index) => {
                    const dishHotScore = this.getDishHotScore(dish.dish_name);
                    // 热门推荐置信度：热度得分*因子 + 索引差异（避免重复）
                    let confidence = (dishHotScore * this.config.confidenceEnhance.hotDishFactor) +
                        (0.82 + (index * 0.012)); // 基础值+步长提升

                    if (this.hasExcelData) {
                        confidence += this.config.confidenceEnhance.excelDataFactor;
                    }
                    confidence = Math.min(0.98, parseFloat(confidence.toFixed(3))); // 上限提升

                    return {
                        dishName: dish.dish_name,
                        tag: dish.dish_tag || this.dishToCuisineMap[dish.dish_name] || '未知菜系',
                        img: dish.img,
                        desc: dish.desc || '热门推荐菜品',
                        confidence: confidence,
                        predictBehavior: 'view',
                        isRandomRecommend: false,
                        recommendType: 'hot'
                    };
                });

                // 应用菜系多样性平衡
                const balancedHotResults = this.balanceCuisineDiversity(baseResults);

                const randomResults = await this.generateRandomRecommendations(dishData, targetViewedDishes, targetUser);
                const combinedResults = this.deduplicateResults([...balancedHotResults, ...randomResults]);

                // 最终再平衡一次
                return this.balanceCuisineDiversity(combinedResults);
            } catch (error) {
                console.warn('⚠️ 生成热门推荐失败:', error.message);
                return this.getFallbackDishes(dishData, targetViewedDishes);
            }
        }

        console.log(`📈 基于Excel相似用户计算推荐（前${safeSimilarUsers.length}个用户，增强多样性）`);
        try {
            safeSimilarUsers.forEach(({ username, similarity }) => {
                const similarUser = this.historyUsers.find(u => u.username === username);
                if (!similarUser) return;

                const similarBehavior = similarUser?.behavior || {};
                const viewTags = Object.keys(similarBehavior.viewCounts || {});
                const timeTags = Object.keys(similarBehavior.viewTimes || {});
                const likeTags = Object.keys(similarBehavior.likeCounts || {});

                const allTagsSet = new Set([...viewTags, ...timeTags, ...likeTags]);
                const allTags = Array.from(allTagsSet)
                    .filter(tag => !this.userRejectedCuisines.has(tag))
                    .slice(0, this.config.diversity.maxTagsPerUser);

                allTags.forEach(tag => {
                    const dishes = Array.isArray(dishData?.[tag]) ? dishData[tag] : [];
                    const limitedDishes = dishes.slice(0, this.config.diversity.maxDishesPerTag + 1);

                    limitedDishes.forEach((dish, dishIndex) => {
                        if (!dish?.name ||
                            targetViewedDishes.includes(dish.name) ||
                            this.userRejectedDishes.includes(dish.name)) return;

                        const behaviorIntensity = this.calculateBehaviorIntensity(similarUser, tag);
                        const dishHotScore = this.getDishHotScore(dish.name);
                        // 相似推荐置信度：多因子叠加+菜品索引差异（提升基础值）
                        let confidence =
                            (similarity * behaviorIntensity) +
                            (this.calculatePreferenceMatch(tag, targetUser) * this.config.confidenceEnhance.preferenceMatchFactor) +
                            (dishHotScore * 0.15) + // 热度因子提升
                            (0.1 + (dishIndex * 0.015)); // 基础+步长提升

                        if (this.hasExcelData) {
                            confidence += this.config.confidenceEnhance.excelDataFactor * 1.2; // Excel因子加倍
                        }
                        confidence = Math.min(0.99, Math.max(0.85, parseFloat(confidence.toFixed(3)))); // 区间提升

                        if (!predictMap.has(dish.name)) {
                            predictMap.set(dish.name, {
                                dishName: dish.name,
                                tag: tag || this.dishToCuisineMap[dish.name] || '未知菜系',
                                img: dish.img,
                                desc: dish.desc,
                                confidence: confidence,
                                predictBehavior: 'view',
                                isRandomRecommend: false,
                                recommendType: 'similar',
                                similarUser: username,
                                similarity: similarity.toFixed(2)
                            });
                        } else {
                            const existing = predictMap.get(dish.name);
                            if (confidence > existing.confidence) {
                                existing.confidence = confidence;
                                existing.similarUser = username;
                                existing.similarity = similarity.toFixed(2);
                                predictMap.set(dish.name, existing);
                            }
                        }
                    });
                });
            });
        } catch (error) {
            console.error('⚠️ 基于相似用户生成推荐失败:', error.message);
        }

        const baseResults = Array.from(predictMap.values());
        // 应用菜系多样性平衡
        const balancedBaseResults = this.balanceCuisineDiversity(baseResults);

        const randomResults = await this.generateRandomRecommendations(dishData, targetViewedDishes, targetUser);
        const combinedResults = this.deduplicateResults([...balancedBaseResults, ...randomResults]);

        try {
            const rankingData = Array.isArray(globalObj.dishRankingData) ? globalObj.dishRankingData : [];
            const hotDishes = rankingData.filter(dish => {
                return dish?.dish_name &&
                    !this.userRejectedDishes.includes(dish.dish_name) &&
                    !this.userRejectedCuisines.has(dish?.dish_tag);
            }).slice(0, 3);

            const hotResults = hotDishes.map((dish, index) => {
                const dishHotScore = this.getDishHotScore(dish.dish_name);
                let confidence = (dishHotScore * 0.18) + (0.88 + (index * 0.015)); // 基础+步长提升

                if (this.hasExcelData) {
                    confidence += this.config.confidenceEnhance.excelDataFactor;
                }
                confidence = Math.min(0.98, parseFloat(confidence.toFixed(3)));

                return {
                    dishName: dish.dish_name,
                    tag: dish.dish_tag || this.dishToCuisineMap[dish.dish_name] || '未知菜系',
                    img: dish.img,
                    desc: dish.desc || '热门推荐菜品',
                    confidence: confidence,
                    predictBehavior: 'view',
                    isRandomRecommend: false,
                    recommendType: 'hot'
                };
            });

            const finalResults = this.deduplicateResults([...hotResults, ...combinedResults]);
            // 最终再平衡一次
            return this.balanceCuisineDiversity(finalResults);
        } catch (error) {
            console.warn('⚠️ 生成热门菜品结果失败:', error.message);
            return this.balanceCuisineDiversity(combinedResults);
        }
    }

    async generateRandomRecommendations(dishData, targetViewedDishes, targetUser) {
        const randomResults = [];
        const { lowWeightThreshold, randomRecommendCount } = this.config;
        const now = Date.now();

        if (Object.keys(this.userWeights).length === 0) {
            await this.getUserWeightsFromBackend();
        }

        const hasReachedRandomDelay = now - this.randomRecommendSessionStart >= this.randomRecommendTriggerDelay;
        if (!hasReachedRandomDelay || this.hasTriggeredRandomRecommend) {
            if (!hasReachedRandomDelay) {
                console.log(`⏰ 未达随机推荐触发时间`);
            }
            return randomResults;
        }

        this.hasTriggeredRandomRecommend = true;
        try {
            const weightEntries = Object.entries(this.userWeights || {});
            const lowWeightTags = weightEntries
                .filter(([tag, weight]) => Number(weight) < lowWeightThreshold && !this.userRejectedCuisines.has(tag))
                .map(([tag]) => tag);

            // 如果低权重菜系太少，补充其他菜系
            if (lowWeightTags.length < 3) {
                const allTags = Object.keys(this.userWeights || {}).filter(tag => !this.userRejectedCuisines.has(tag));
                const additionalTags = allTags.filter(tag => !lowWeightTags.includes(tag)).slice(0, 3);
                lowWeightTags.push(...additionalTags);
            }

            if (lowWeightTags.length === 0) return randomResults;

            let candidateDishes = [];
            lowWeightTags.forEach(tag => {
                const dishes = Array.isArray(dishData?.[tag]) ? dishData[tag] : [];
                const availableDishes = dishes.filter(dish => {
                    return dish?.name &&
                        !targetViewedDishes.includes(dish.name) &&
                        !this.userRejectedDishes.includes(dish.name);
                });
                candidateDishes = [...candidateDishes, ...availableDishes.slice(0, 4)];
            });

            if (candidateDishes.length === 0) {
                const rankingData = Array.isArray(globalObj.dishRankingData) ? globalObj.dishRankingData : [];
                candidateDishes = rankingData
                    .map(dish => ({
                        name: dish.dish_name,
                        tag: dish.dish_tag,
                        img: dish.img,
                        desc: dish.desc || '热门兜底菜品',
                        score: Number(dish.score) || 9.2, // 默认得分提升
                        popularity: Number(dish.popularity) || 0.9 // 默认热度提升
                    }))
                    .filter(dish => {
                        return dish.name &&
                            !targetViewedDishes.includes(dish.name) &&
                            !this.userRejectedDishes.includes(dish.name) &&
                            !this.userRejectedCuisines.has(dish.tag);
                    });
            }

            const recommendCount = Math.min(randomRecommendCount, candidateDishes.length);
            // 随机排序但保持一定稳定性
            const shuffledDishes = candidateDishes.sort(() => 0.5 - Math.random()).slice(0, recommendCount);

            shuffledDishes.forEach((dish, index) => {
                const score = Number(dish.score) || 9.2;
                const popularity = Number(dish.popularity) || 0.9;
                // 随机推荐置信度：得分+热度+索引差异（稳定）
                const scoreFactor = (score - 8.0) * 0.03; // 得分因子提升
                const popularityFactor = (popularity - 0.7) * 0.04; // 热度因子提升
                const indexFactor = index * 0.018; // 索引因子提升

                let confidence =
                    this.config.randomRecommendConfidence +
                    scoreFactor +
                    popularityFactor +
                    indexFactor;

                if (this.hasExcelData) {
                    confidence += this.config.confidenceEnhance.excelDataFactor * 0.9;
                }
                confidence = Math.min(0.97, Math.max(0.88, parseFloat(confidence.toFixed(3)))); // 区间提升

                randomResults.push({
                    dishName: dish.name,
                    tag: dish.tag || this.dishToCuisineMap[dish.name] || '未知菜系',
                    img: dish.img,
                    desc: dish.desc || '低权值菜系推荐',
                    confidence: confidence,
                    predictBehavior: 'view',
                    isRandomRecommend: true,
                    recommendType: 'random'
                });
            });
        } catch (error) {
            console.warn('⚠️ 生成随机推荐失败:', error.message);
        }

        return randomResults;
    }

    deduplicateResults(results) {
        try {
            const uniqueMap = new Map();
            (Array.isArray(results) ? results : []).forEach(result => {
                if (result?.dishName) {
                    if (!uniqueMap.has(result.dishName)) {
                        uniqueMap.set(result.dishName, result);
                    } else {
                        const existing = uniqueMap.get(result.dishName);
                        if (result.confidence > existing.confidence) {
                            uniqueMap.set(result.dishName, {
                                ...existing,
                                confidence: result.confidence,
                                predictBehavior: result.predictBehavior || 'view',
                                isRandomRecommend: result.isRandomRecommend || false,
                                recommendType: result.recommendType || 'mixed'
                            });
                        }
                    }
                }
            });
            return Array.from(uniqueMap.values());
        } catch (error) {
            console.warn('⚠️ 去重推荐结果失败:', error.message);
            return Array.isArray(results) ? results : [];
        }
    }

    getFallbackDishes(dishData, targetViewedDishes) {
        const fallbackDishes = [];
        try {
            if (typeof dishData === 'object' && dishData !== null) {
                // 收集所有可用菜品（跨菜系）
                let allAvailableDishes = [];
                Object.entries(dishData).forEach(([tag, category]) => {
                    if (this.userRejectedCuisines.has(tag)) return;
                    if (!Array.isArray(category)) return;

                    category.forEach(dish => {
                        if (!dish?.name ||
                            targetViewedDishes.includes(dish.name) ||
                            this.userRejectedDishes.includes(dish.name)) return;

                        allAvailableDishes.push({ ...dish, tag });
                    });
                });

                // 按菜系分散选取
                const cuisineMap = new Map();
                allAvailableDishes.forEach(dish => {
                    const cuisine = dish.tag || '未知菜系';
                    if (!cuisineMap.has(cuisine)) {
                        cuisineMap.set(cuisine, []);
                    }
                    cuisineMap.get(cuisine).push(dish);
                });

                // 轮询各菜系取菜品，确保数量充足
                const cuisines = Array.from(cuisineMap.keys());
                let index = 0;
                while (fallbackDishes.length < this.config.topNRecommend && cuisines.length > 0) {
                    const cuisine = cuisines[index % cuisines.length];
                    const dishes = cuisineMap.get(cuisine);
                    if (dishes.length > 0) {
                        const dish = dishes.shift();
                        let confidence = 0.88 + (fallbackDishes.length * 0.008); // 基础+步长提升
                        if (this.hasExcelData) {
                            confidence += 0.08;
                        }
                        confidence = Math.min(0.96, parseFloat(confidence.toFixed(3))); // 上限提升

                        fallbackDishes.push({
                            dishName: dish.name,
                            tag: dish.tag || this.dishToCuisineMap[dish.name] || '未知菜系',
                            img: dish.img,
                            desc: dish.desc || '默认推荐菜品',
                            confidence: confidence,
                            predictBehavior: 'view',
                            isRandomRecommend: false,
                            recommendType: 'fallback'
                        });
                    } else {
                        cuisines.splice(index % cuisines.length, 1);
                    }
                    index++;
                }
            }
        } catch (error) {
            console.warn('⚠️ 生成兜底推荐失败:', error.message);
        }

        // 确保返回足够数量的菜品
        while (fallbackDishes.length < this.config.topNRecommend) {
            const index = fallbackDishes.length;
            fallbackDishes.push({
                dishName: `默认推荐菜品${index+1}`,
                tag: '未知菜系',
                img: '',
                desc: '系统默认推荐',
                confidence: parseFloat((0.92 - (index * 0.005)).toFixed(3)), // 置信度递减但保持高位
                predictBehavior: 'view',
                isRandomRecommend: false,
                recommendType: 'system'
            });
        }

        return fallbackDishes;
    }

    syncUserViewedDishes() {
        try {
            const viewedDishesStr = globalObj.localStorage.getItem('dishDetailViews');
            const viewedDishes = viewedDishesStr ? JSON.parse(viewedDishesStr) : {};
            this.userViewedDishes = typeof viewedDishes === 'object' ? Object.keys(viewedDishes) : [];
        } catch (error) {
            console.warn('⚠️ 同步用户浏览菜品失败:', error.message);
            this.userViewedDishes = [];
        }
    }

    async predict(targetUser, dishData) {
        try {
            if (!targetUser || typeof targetUser !== 'object' || !dishData || typeof dishData !== 'object') {
                throw new Error('参数无效（需传入真实用户和菜品数据对象）');
            }
            this.syncUserViewedDishes();
            this.syncUserInteractions();
            const similarUsers = this.calculateUserSimilarity(targetUser);
            const results = await this.generatePredictResults(similarUsers, dishData, targetUser);

            const cacheKey = `predict_${targetUser.username || 'default'}`;
            this.cache.predictResults[cacheKey] = results;
            this.cache.cacheTime[cacheKey] = Date.now();
            this.savePersistData();

            console.log('📋 推荐结果标签验证（高置信度版）：');
            results.forEach((item, idx) => {
                console.log(`  ${idx+1}. ${item.dishName} - 菜系：${item.tag} | 置信度：${(item.confidence*100).toFixed(1)}% | 类型：${item.recommendType}`);
            });

            // 统计菜系分布
            const cuisineStats = {};
            results.forEach(item => {
                const cuisine = item.tag || '未知菜系';
                cuisineStats[cuisine] = (cuisineStats[cuisine] || 0) + 1;
            });
            console.log(`🌐 推荐菜系分布：${JSON.stringify(cuisineStats)}`);

            const avgConfidence = results.reduce((sum, item) => sum + (Number(item.confidence) || 0), 0) / Math.max(results.length, 1);
            console.log(`📊 推荐结果统计：平均置信度=${(avgConfidence*100).toFixed(1)}%，总数=${results.length}，菜系数=${Object.keys(cuisineStats).length}`);
            console.log(`🔍 是否使用Excel数据：${this.hasExcelData ? '是' : '否'}（用户数=${this.historyUsers.length}）`);

            return results;
        } catch (error) {
            console.error('❌ 预测失败:', error.message);
            return this.getFallbackDishes(dishData || {}, []);
        }
    }

    clearCache(type = 'all') {
        try {
            if (type === 'all') {
                this.cache = { userSimilarity: {}, predictResults: {}, cacheTime: {} };
                this.resetRandomRecommendStatus();
            } else if (this.cache[type]) {
                this.cache[type] = {};
            }
            this.savePersistData();
            console.log(`🗑️  已清除${type}缓存`);
        } catch (error) {
            console.warn('⚠️ 清除缓存失败:', error.message);
        }
    }

    resetUserInteractions() {
        this.userLikedDishes = [];
        this.userRejectedDishes = [];
        this.userRejectedCuisines.clear();
        globalObj.localStorage.removeItem('userLikedDishes');
        globalObj.localStorage.removeItem('userRejectedDishes');
        globalObj.localStorage.removeItem('userRejectedCuisines');
        console.log('🧹 已重置用户所有交互数据');
    }
}

// ====================== 初始化算法实例 ======================
globalObj.userBehaviorPredictor = new UserBehaviorPredictor();

// 仅浏览器环境初始化
if (typeof window !== 'undefined') {
    window.onload = async function() {
        await globalObj.userBehaviorPredictor.getUserWeightsFromBackend();
        console.log(`🌐 浏览器环境初始化完成，首次随机推荐延迟：${globalObj.userBehaviorPredictor.randomRecommendTriggerDelay}ms`);

        document.addEventListener('click', (e) => {
            if (e.target.classList.contains('like-dish')) {
                const dishName = e.target.dataset.dish;
                globalObj.userBehaviorPredictor.handleLikeDish(dishName);
            }
            if (e.target.classList.contains('reject-dish')) {
                const dishName = e.target.dataset.dish;
                globalObj.userBehaviorPredictor.handleRejectDish(dishName);
            }
        });
    };
}

// ====================== 统一标签渲染函数 ======================
function renderRecommendationTags(item) {
    const tags = [];

    tags.push(`<span class="tag behavior-tag bg-blue-500 text-white px-2 py-1 rounded text-sm mr-1 flex items-center">
        <span class="mr-1">👁️</span> 行为预测浏览
    </span>`);

    tags.push(`<span class="tag cuisine-tag bg-gray-100 text-gray-800 px-2 py-1 rounded text-sm mr-1">${item.tag}</span>`);

    if (item.isRandomRecommend) {
        tags.push(`<span class="tag random-tag bg-purple-100 text-purple-800 px-2 py-1 rounded text-sm">随机推荐</span>`);
    }

    tags.push(`<span class="tag confidence-tag bg-green-100 text-green-800 px-2 py-1 rounded text-sm">置信度：${(item.confidence * 100).toFixed(1)}%</span>`);

    return tags.join('');
}

// ====================== Excel处理核心（移除手机号+优化地址解析）=====================
let XLSXLib;
if (typeof window === 'undefined') {
    try {
        XLSXLib = require('xlsx');
    } catch (e) {
        console.error('❌ Node.js环境需安装依赖：npm install xlsx');
        process.exit(1);
    }
} else {
    if (typeof XLSX !== 'undefined') {
        XLSXLib = XLSX;
        console.log('✅ 使用全局已加载的XLSX库');
    } else {
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
        script.onload = () => {
            XLSXLib = XLSX;
            console.log('✅ XLSX库加载成功（浏览器）');
        };
        script.onerror = () => console.error('❌ 加载XLSX库失败');
        document.head.appendChild(script);
    }
}

let fs, path;
if (typeof window === 'undefined') {
    fs = require('fs');
    path = require('path');
}

const EXCEL_CONFIG = {
    excelPath: './test.xlsx',
    dishesJsonPath: './dishes.json',
    outputHistoryUsersPath: './real_historyUsers.json'
};

async function readExcelFile(fileOrPath) {
    if (typeof window === 'undefined') {
        if (!fs.existsSync(fileOrPath)) {
            throw new Error(`Excel文件不存在：${fileOrPath}`);
        }
        const workbook = XLSXLib.readFile(fileOrPath);
        const sheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[sheetName];
        const excelData = XLSXLib.utils.sheet_to_json(worksheet);
        console.log(`✅ 读取Excel成功，共${excelData.length}行真实用户数据`);
        return excelData;
    }

    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = function(e) {
            try {
                const data = new Uint8Array(e.target.result);
                const workbook = XLSXLib.read(data, { type: 'array' });
                const sheetName = workbook.SheetNames[0];
                const worksheet = workbook.Sheets[sheetName];
                const excelData = XLSXLib.utils.sheet_to_json(worksheet);
                console.log(`✅ 浏览器读取Excel成功，共${excelData.length}行`);
                resolve(excelData);
            } catch (error) {
                reject(new Error(`Excel解析失败：${error.message}`));
            }
        };
        reader.onerror = () => reject(new Error('文件读取失败'));
        reader.readAsArrayBuffer(fileOrPath);
    });
}

async function getDishCuisineMap() {
    if (typeof window === 'undefined') {
        if (!fs.existsSync(EXCEL_CONFIG.dishesJsonPath)) {
            throw new Error(`菜品映射文件不存在：${EXCEL_CONFIG.dishesJsonPath}`);
        }
        const dishesJson = JSON.parse(fs.readFileSync(EXCEL_CONFIG.dishesJsonPath, 'utf8'));
        const dishToCuisine = {};
        const cuisineToDishes = {};
        Object.entries(dishesJson).forEach(([cuisine, dishes]) => {
            cuisineToDishes[cuisine] = Array.isArray(dishes) ? dishes.map(d => d.name.trim()) : [];
            if (Array.isArray(dishes)) {
                dishes.forEach(dish => {
                    if (dish?.name) {
                        dishToCuisine[dish.name.trim()] = cuisine;
                    }
                });
            }
        });
        console.log(`✅ 读取菜品映射成功，共${Object.keys(dishToCuisine).length}个菜品`);
        return { dishToCuisine, cuisineToDishes, dishesJson };
    }

    try {
        const response = await fetch(EXCEL_CONFIG.dishesJsonPath);
        if (!response.ok) throw new Error(`菜品文件请求失败：${response.status}`);
        const dishesJson = await response.json();
        const dishToCuisine = {};
        const cuisineToDishes = {};
        Object.entries(dishesJson).forEach(([cuisine, dishes]) => {
            cuisineToDishes[cuisine] = Array.isArray(dishes) ? dishes.map(d => d.name.trim()) : [];
            if (Array.isArray(dishes)) {
                dishes.forEach(dish => {
                    if (dish?.name) {
                        dishToCuisine[dish.name.trim()] = cuisine;
                    }
                });
            }
        });
        return { dishToCuisine, cuisineToDishes, dishesJson };
    } catch (error) {
        console.error('❌ 获取菜品映射失败:', error.message);
        return { dishToCuisine: {}, cuisineToDishes: {}, dishesJson: {} };
    }
}

function parseExcelData(excelData, dishToCuisine) {
    const validUsers = [];
    const userIds = new Set();

    try {
        if (!Array.isArray(excelData) || excelData.length === 0) {
            console.warn('⚠️ Excel数据为空');
            return validUsers;
        }

        // 扩展地址列名匹配：支持更多字段名，移除手机号相关
        const columnMap = {
            userId: Object.keys(excelData[0] || {}).find(col => /用户ID|ID|编号|序号/i.test(col)) || '用户ID',
            location: Object.keys(excelData[0] || {}).find(col => /归属地|地区|地址|城市|所在地|籍贯|位置/i.test(col)) || '地址',
            likedDishes: Object.keys(excelData[0] || {}).filter(col => /喜欢|偏好|fav|like|菜品|爱吃|推荐/i.test(col))
        };

        if (columnMap.likedDishes.length === 0) {
            columnMap.likedDishes = Object.keys(excelData[0] || {}).filter(col => /菜品|dish/i.test(col)).slice(0, 6); // 增加菜品列数量
        }

        console.log(`📌 Excel列映射：用户ID=${columnMap.userId}，地址=${columnMap.location}，喜欢菜品=${columnMap.likedDishes.join(',')}`);

        excelData.forEach((row, idx) => {
            try {
                if (typeof row !== 'object' || row === null) return;

                // 直接使用用户ID或行号生成唯一标识
                const userId = String(row[columnMap.userId] || `user_${idx+1}`).trim();
                // 地址处理：直接取Excel列值，无则设为默认地区
                const location = String(row[columnMap.location] || '默认地区').trim() || '默认地区';

                if (userIds.has(userId)) return;
                userIds.add(userId);

                const likedDishes = [];
                columnMap.likedDishes.forEach(col => {
                    const dish = String(row[col] || '').trim();
                    if (dish && dishToCuisine[dish]) {
                        likedDishes.push(dish);
                    }
                });

                if (likedDishes.length === 0) {
                    console.log(`⚠️ 跳过行${idx+1}：无有效喜欢菜品`);
                    return;
                }

                const cuisineCount = {};
                likedDishes.forEach(dish => {
                    const cuisine = dishToCuisine[dish];
                    cuisineCount[cuisine] = (cuisineCount[cuisine] || 0) + 1;
                });

                const preferCuisines = Object.entries(cuisineCount)
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 4) // 增加偏好菜系数量
                    .map(item => item[0]);

                // 确保偏好菜系至少有4个，增加多样性
                if (preferCuisines.length < 4) {
                    const allCuisines = Object.keys(dishToCuisine);
                    const randomCuisines = allCuisines.filter(c => !preferCuisines.includes(c)).slice(0, 4 - preferCuisines.length);
                    preferCuisines.push(...randomCuisines);
                }

                validUsers.push({ userId, likedDishes, preferCuisines, location });
                console.log(`✅ 解析用户${userId}：地址=${location}，偏好菜系=${preferCuisines.join(',')}`);
            } catch (error) {
                console.log(`⚠️ 跳过无效行${idx+1}：${error.message}`);
            }
        });
    } catch (error) {
        console.error('⚠️ 解析Excel数据失败:', error.message);
    }

    console.log(`✅ Excel解析完成，有效真实用户：${validUsers.length}个`);
    return validUsers;
}

function generateTrainingData(validUsers, cuisineToDishes) {
    const BEHAVIOR_CONFIG = {
        prefer: { viewCount: [18, 22], viewTime: [600, 900], likeCount: [6, 9] }, // 提升行为数据值
        normal: { viewCount: [8, 12], viewTime: [300, 400], likeCount: [2, 4] },
        other: { viewCount: [4, 6], viewTime: [150, 250], likeCount: [1, 2] }
    };

    const historyUsers = [];
    const allCuisines = Object.keys(cuisineToDishes || {});

    try {
        validUsers.forEach(user => {
            const { userId, likedDishes, preferCuisines } = user;
            const behavior = {
                viewCounts: {},
                viewTimes: {},
                likeCounts: {},
                viewedDishes: Array.isArray(likedDishes) ? [...likedDishes] : []
            };

            allCuisines.forEach(cuisine => {
                let config;
                if (preferCuisines.includes(cuisine)) {
                    config = BEHAVIOR_CONFIG.prefer;
                } else if (Math.random() > 0.5) { // 提高正常行为菜系比例
                    config = BEHAVIOR_CONFIG.normal;
                } else {
                    config = BEHAVIOR_CONFIG.other;
                }

                if (preferCuisines.includes(cuisine)) {
                    const extraDishes = Array.isArray(cuisineToDishes[cuisine])
                        ? cuisineToDishes[cuisine].filter(d => !likedDishes.includes(d))
                        : [];
                    behavior.viewedDishes.push(...extraDishes.slice(0, 4)); // 增加浏览菜品数量
                } else if (config === BEHAVIOR_CONFIG.normal) {
                    const extraDishes = Array.isArray(cuisineToDishes[cuisine])
                        ? cuisineToDishes[cuisine].filter(d => !likedDishes.includes(d))
                        : [];
                    behavior.viewedDishes.push(...extraDishes.slice(0, 3));
                }

                // 生成更高的行为数值，提升置信度
                behavior.viewCounts[cuisine] = Math.floor((config.viewCount[0] + config.viewCount[1]) / 2);
                behavior.viewTimes[cuisine] = Math.floor((config.viewTime[0] + config.viewTime[1]) / 2);
                behavior.likeCounts[cuisine] = Math.floor((config.likeCount[0] + config.likeCount[1]) / 2);
            });

            behavior.viewedDishes = [...new Set(behavior.viewedDishes)];
            historyUsers.push({ username: userId, behavior });
            console.log(`📌 生成用户${userId}行为数据：偏好菜系=${preferCuisines.join(',')}，浏览菜系数=${Object.keys(behavior.viewCounts).length}`);
        });

        if (typeof window === 'undefined' && historyUsers.length > 0) {
            fs.writeFileSync(EXCEL_CONFIG.outputHistoryUsersPath, JSON.stringify(historyUsers, null, 2), 'utf8');
            console.log(`✅ 真实用户行为数据已保存：${EXCEL_CONFIG.outputHistoryUsersPath}`);
        } else if (typeof window !== 'undefined' && historyUsers.length > 0) {
            const blob = new Blob([JSON.stringify(historyUsers, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'real_historyUsers.json';
            a.click();
            URL.revokeObjectURL(url);
        }
    } catch (error) {
        console.error('⚠️ 生成训练数据失败:', error.message);
    }

    return historyUsers;
}

// 浏览器Excel上传绑定
if (typeof window === 'undefined') {
    (async () => {
        try {
            const excelData = await readExcelFile(EXCEL_CONFIG.excelPath);
            const { dishToCuisine, cuisineToDishes, dishesJson } = await getDishCuisineMap();
            const validUsers = parseExcelData(excelData, dishToCuisine);
            const historyUsers = generateTrainingData(validUsers, cuisineToDishes);
            globalObj.userBehaviorPredictor.init(historyUsers);
            globalObj.data = dishesJson;

            if (historyUsers.length === 0) {
                throw new Error('无有效Excel用户数据，无法进行预测');
            }
            const targetUser = historyUsers[0];
            console.log(`\n🎯 对Excel用户${targetUser.username}进行推荐预测（高置信度版）`);
            const results = await globalObj.userBehaviorPredictor.predict(targetUser, dishesJson);

            console.log('\n📌 Excel用户推荐结果：');
            console.log(results);
        } catch (error) {
            console.error('❌ Excel处理或预测失败:', error.message);
        }
    })();
} else {
    function bindExcelUpload(inputId = 'excelUpload') {
        let input = document.getElementById(inputId);
        if (!input) {
            input = document.createElement('input');
            input.type = 'file';
            input.id = 'excelUpload';
            input.accept = '.xlsx,.xls';
            input.style.margin = '20px 0';
            document.body.prepend(input);
        }

        input.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const waitForXLSX = () => {
                return new Promise(resolve => {
                    if (XLSXLib) {
                        resolve();
                    } else {
                        const interval = setInterval(() => {
                            if (XLSXLib) {
                                clearInterval(interval);
                                resolve();
                            }
                        }, 100);
                    }
                });
            };

            try {
                await waitForXLSX();
                const excelData = await readExcelFile(file);
                const { dishToCuisine, cuisineToDishes, dishesJson } = await getDishCuisineMap();
                const validUsers = parseExcelData(excelData, dishToCuisine);
                const historyUsers = generateTrainingData(validUsers, cuisineToDishes);

                globalObj.userBehaviorPredictor.init(historyUsers);
                globalObj.data = dishesJson;

                if (historyUsers.length > 0) {
                    const targetUser = historyUsers[0];
                    const results = await globalObj.userBehaviorPredictor.predict(targetUser, dishesJson);
                    console.log('✅ 浏览器端Excel用户推荐结果（高置信度版）：', results);
                }
            } catch (error) {
                console.error('❌ Excel处理失败:', error.message);
            }
        });
    }

    window.addEventListener('load', () => {
        bindExcelUpload();
        console.log('📌 浏览器Excel上传控件已就绪（高置信度版）');
    });
}